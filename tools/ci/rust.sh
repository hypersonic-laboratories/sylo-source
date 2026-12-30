#!/usr/bin/env bash
# Runs the Rust checks in crypto/: the crate gates (the allowlist and release age, the reviewed proc macros, cargo-deny, cargo-vet and its
# policy and store), the release guard's own test, the shipped build's and the refusals' own tests, rustfmt, the Clippy bans' escapes, Clippy
# (no warning, and every ban flagged where it's called on purpose), Clippy as the modules ship, the tests, the docs, Clippy for wasm32, then
# the WebAssembly module: its three builds (the Workers' release module, the key page's and the test build), that no release build turns on the
# test-only inputs, that none holds a path of this machine, that both release modules build again to the same bytes, and its tests in Node and
# workerd.
# Every run first refuses an environment, a toolchain pin or a workspace that would change it. None of our
# graph compiles unless the gates passed; after that every check runs even when one before it failed. It needs bash, Node, Python 3.11 or
# later, rustup and the toolchain crypto/rust-toolchain.toml pins (`rustup toolchain install` in crypto/), and no git checkout. Usage:
#   tools/ci/rust.sh                    all of it, as CI's rust job runs it
#   tools/ci/rust.sh gates              the crate gates alone, all but the one that asks crates.io (the store against the audit sets as published,
#                                       which only `guard` and the run of all of it make, so a run's many jobs don't all ask at once); a pass
#                                       writes the stamp every build of the module requires
#   tools/ci/rust.sh guard              all the crate gates, then the release guard, which a production deploy runs first
#   tools/ci/rust.sh wasm [<which>]     the module, once the gates passed on these inputs: `all` (the default) its three builds, `shipped` the
#                                       two release modules alone (the Workers' and the key page's), `release` the release guard and then them
#   tools/ci/rust.sh mobile <platform> <which>
#                                       the mobile binding for `android` or `ios`, once the gates passed on these inputs: `release` or
#                                       `vectors` (the test build) its static libraries, `tests` its tests for the emulator or the simulator
#   tools/ci/rust.sh origins <artifact>...
#                                       fails unless each artifact holds the key page origins of staging and production and no other
#                                       `https://keys.*.sylo.im` (a dev build, with SYLO_DEV_KEY_ORIGIN set, holds its owner's and production's)
#   tools/ci/rust.sh install-vet        only cargo-vet at the version pinned here, built into RUNNER_TEMP unless it is there (CI restores it from a cache)
#   tools/ci/rust.sh vet|deny [<args>]  cargo-vet or cargo-deny, at the versions pinned here
#   tools/ci/rust.sh desktop [gates | lint | version | build | bundle | dmg | updater-tarball | installers | home-component [--from <folder>] |
#                    notarize <zip> [options] | notarize-dmg [options] | vet|deny [<args>]]
#                                       the same for the desktop app's workspace, apps/desktop/src-tauri: its crate gates (the default;
#                                       `gates` leaves out the check against the audit sets as published; `lint`, rustfmt and Clippy alone, as
#                                       build runs them, with a stub for the web build when there is none, for a pull request into dev), under its own deny.toml and
#                                       supply-chain/, whose pass writes the stamp its build requires; `version`,
#                                       a channel's version strings; `build [--target <triple>]`, once they passed on these inputs, rustfmt,
#                                       Clippy, its tests and the app for this machine (or that target), with the web build in apps/app/dist/web
#                                       compiled in; `bundle [--universal]`, on macOS, that build as an app bundle (arm64 and x86_64 in one with
#                                       --universal), signed with the identity SYLO_MAC_SIGNING_IDENTITY names, or ad hoc without one; `dmg`
#                                       and `updater-tarball`, on macOS, that bundle in a DMG (signed too when that identity is a Developer
#                                       ID) and in the updater's .app.tar.gz; `installers`, on Windows and Linux, the setup, or the AppImage and
#                                       the .deb, from that build, with the network closed to the bundler (on Windows signed by the command
#                                       SYLO_WIN_SIGN_CONFIG names, tools/ci/win-sign.sh's, and carrying the home's bundle when apps/home's
#                                       build made one); `notarize`, on macOS, Sylo.app, signed with a Developer ID, notarized by Apple, stapled
#                                       and zipped to <zip>; `notarize-dmg`, its DMG the same way; `home-component`, on macOS or Windows, your
#                                       Sylo's runtime for that system (workerd for each Mac, or for Windows on x64, from the lockfile's packages
#                                       by their integrity), on a Mac signed with its exact entitlements as SYLO_MAC_SIGNING_IDENTITY says (ad hoc
#                                       without one) and notarized with a Developer ID, on Windows signed by tools/ci/win-sign.sh when
#                                       SYLO_WIN_SIGN_CONFIG says signing is set up (unsigned without it), then checked against src/home/pin.rs
#                                       and gzipped in target/home-component/out; or cargo-vet or cargo-deny there. `--channel
#                                       <staging|production> --run <n>` after version, build, bundle, dmg, updater-tarball, installers, notarize
#                                       or notarize-dmg names a release channel's build (its identity, tauri.<channel>.json, and version); without
#                                       them a build is a developer's, as tauri.conf.json and the crate's version say. `--owner <name>` after build
#                                       or bundle is a developer's build for that owner's personal dev environment: their identity, SYLO_EDGE_URL its edge, and no updater
#                                       unless `--owner-feed <https address of the feed, ending in desktop/latest.json>` (build) gives it the dev feed (signed by the dev
#                                       key, src/updates/channel.rs `of_owner_build`) and `--run <n>` its number (`X.Y.Z-dev.<n>`). The installers and the DMG land in target/installers/.
set -Eeuo pipefail
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)); then
  printf 'error: bash 4.4 or later required, found %s\n' "${BASH_VERSION}" >&2
  exit 1
fi
shopt -s inherit_errexit
unset CDPATH
# A transfer that stalls ends, and --retry tries it again: curl waits forever by default, and a CI job sat on one for 40 minutes.
readonly CURL_BOUNDS=(--connect-timeout 20 --max-time 600 --speed-limit 102400 --speed-time 30)
# GitHub's release downloads answer 504 for minutes at a time (2026-11-09): --retry 8 backs off 1, 2, 4 ... 128 s, about 4 minutes in all.
# --retry-all-errors too, as a Mac's downloader reports that 504 over HTTP/2 as error 56, which --retry alone takes as final.

# cargo-vet 0.10.2 has no prebuilt binaries, so it's built here from its crates.io source, pinned by that .crate's sha256 (crates.io's checksum).
readonly VET_VERSION=0.10.2
readonly VET_CRATE_SHA256=dd93790018205cbbfa161f078ca4631afa8ed57fc8f32482268bcfdf0c0d7499
readonly DENY_VERSION=0.20.2
# llvm-mingw (github.com/mstorsjo/llvm-mingw, free licences, no Microsoft SDK): the C compiler and Windows headers `desktop lint` checks the whole
# app for Windows with, from Linux and macOS (x86_64-pc-windows-gnu: the same cfg(windows) code the release's msvc build compiles; a check links
# nothing). Pinned by the release assets' sha256 (the release page's digests).
readonly MINGW_VERSION=20261202
tmpdir=""
failed=()
# A DMG `desktop dmg` mounted, detached whenever the run ends.
mounted=""
# The stub web build's index.html `desktop lint` made when there was none, removed whenever the run ends.
lint_stub=""

log() { printf '%s\n' "$*" >&2; }
die() {
  log "error: $*"
  exit 1
}
cleanup() {
  local rc=$?
  if [[ -n ${mounted} ]]; then detach "${mounted}"; fi
  if [[ -n ${tmpdir} ]]; then rm -rf -- "${tmpdir}"; fi
  if [[ -n ${lint_stub} ]]; then
    rm -f -- "${lint_stub}"
    rmdir -- "$(dirname -- "${lint_stub}")" "$(dirname -- "$(dirname -- "${lint_stub}")")" 2>/dev/null || true
  fi
  exit "${rc}"
}

# Prints the cargo-deny release asset for this machine, its sha256 (the release's own .sha256 files) and the binary's path inside it.
deny_asset() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"
  case "${os}-${arch}" in
    Linux-x86_64)
      printf '%s %s %s\n' "cargo-deny-${DENY_VERSION}-x86_64-unknown-linux-musl.tar.gz" 9f12ed4c49936e09b48bf862b595cde2fe64fcbd9d74dfacac6131ca824c8d5f \
        "cargo-deny-${DENY_VERSION}-x86_64-unknown-linux-musl/cargo-deny"
      ;;
    Linux-aarch64 | Linux-arm64)
      printf '%s %s %s\n' "cargo-deny-${DENY_VERSION}-aarch64-unknown-linux-musl.tar.gz" 995c82be0defc7a025cae49a2aa2644ce8245c9a3318fc4103907c6a285e8c7d \
        "cargo-deny-${DENY_VERSION}-aarch64-unknown-linux-musl/cargo-deny"
      ;;
    Darwin-arm64)
      printf '%s %s %s\n' "cargo-deny-${DENY_VERSION}-aarch64-apple-darwin.tar.gz" fe67d82a10d8597a3549364cb733a3f9cc1bfff9031b7ae46384a9f2a72090c3 \
        "cargo-deny-${DENY_VERSION}-aarch64-apple-darwin/cargo-deny"
      ;;
    MINGW*-x86_64 | MSYS*-x86_64)
      printf '%s %s %s\n' "cargo-deny-${DENY_VERSION}-x86_64-pc-windows-msvc.tar.gz" 975a22143262fd27476d19ee00c7af67978426e40e1dee94eed6bbade1cf87dc \
        "cargo-deny-${DENY_VERSION}-x86_64-pc-windows-msvc/cargo-deny.exe"
      ;;
    *) die "no pinned cargo-deny for ${os} ${arch}" ;;
  esac
}

# Downloads a tool's release archive once into the cache, checks it against the pinned sha256 on every run, and unpacks the binary to the temp
# dir's top. Arguments: the tool, its version, the function printing its asset, its release download URL and the cache folder.
install_tool() {
  local tool="$1" version="$2" asset="$3" url="$4" cache="$5" pinned name sha member archive found
  pinned="$("${asset}")"
  read -r name sha member <<<"${pinned}"
  archive="${cache}/${name}"
  mkdir -p -- "${cache}"
  if [[ ! -f ${archive} ]]; then
    curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 8 --retry-all-errors "${CURL_BOUNDS[@]}" --output "${archive}" \
      -- "${url}/${name}" || die "download failed: ${name}"
  fi
  if ! printf '%s  %s\n' "${sha}" "${archive}" | sha256sum --check --strict --status; then
    rm -f -- "${archive:?}"
    die "checksum mismatch: ${name}"
  fi
  # tar reads the archive from stdin: given a name like B:/x, GNU tar on Windows takes B for a remote host.
  case ${name} in
    *.tar.gz) tar -xzf - -C "${tmpdir}" --strip-components=1 -- "${member}" <"${archive}" ;;
    *) die "unknown archive type: ${name}" ;;
  esac
  [[ -f ${tmpdir}/${member##*/} ]] || die "${tool} missing from ${name}"
  found="$("${tmpdir}/${tool}" --version)" || die "${tool} from ${name} doesn't run"
  [[ ${found} == "${tool} ${version}" ]] || die "${name} holds ${found}, not ${tool} ${version}"
}

# Whether this is a Windows checkout (Git Bash, MSYS2, Cygwin): the one host that lints the app for Windows natively, in the release's job.
windows_host() {
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) return 0 ;;
    *) return 1 ;;
  esac
}

# Prints the llvm-mingw release asset for this machine and its sha256, or nothing where none is pinned (install_mingw then stops the lint).
mingw_asset() {
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) printf '%s %s\n' "llvm-mingw-${MINGW_VERSION}-ucrt-ubuntu-22.04-x86_64.tar.xz" a6e2251b0e80035795726afe6b8f5be7c095826ff28434188ce18c4b82f0802b ;;
    Darwin-arm64 | Darwin-x86_64) printf '%s %s\n' "llvm-mingw-${MINGW_VERSION}-ucrt-macos-universal.tar.xz" cbf33e0d169989c45f250c01e22f6db85471def1c53474a9b408419de2f2e4fa ;;
    *) ;;
  esac
}

# Downloads llvm-mingw once into the cache, checks the archive against its pinned sha256 on every run, unpacks it once, and prints its bin folder.
# The cache is the job's temp folder on a runner and the person's own cache folder elsewhere (about 0.9 GB unpacked, once a machine, not once a
# checkout), which two prepush runs can share: one run at a time sets it up (a lock a dead run left is taken after 15 minutes), the download lands
# under a temporary name, and the folder is unpacked aside and moved into place, marked whole, so an interrupted run leaves nothing half there.
# Runs in a command substitution, whose own EXIT trap lets the lock go.
install_mingw() {
  local cache="${RUNNER_TEMP:-${XDG_CACHE_HOME:-${HOME}/.cache}/sylo}/llvm-mingw-${MINGW_VERSION}" name sha archive dir unpack actual waited=0
  ((BASH_SUBSHELL > 0)) || die "install_mingw runs in a command substitution, for its lock's trap"
  read -r name sha <<<"$(mingw_asset)"
  [[ -n ${name} ]] || die "no pinned llvm-mingw for $(uname -s) $(uname -m): the app's Windows check can't run here"
  archive="${cache}/${name}"
  dir="${cache}/${name%.tar.xz}"
  mkdir -p -- "${cache}" || die "cannot make ${cache}"
  until mkdir -- "${cache}/.lock" 2>/dev/null; do
    if [[ -n $(find "${cache}/.lock" -maxdepth 0 -mmin +15 2>/dev/null) ]]; then
      rm -rf -- "${cache:?}/.lock"
    fi
    ((waited++ < 960)) || die "another run has held ${cache}/.lock for 16 minutes"
    sleep 1
  done
  # the path is written into the trap: the function's locals are gone by the time its shell exits
  trap "rmdir -- $(printf %q "${cache}/.lock") 2>/dev/null" EXIT
  # a closed terminal (SIGHUP) runs no EXIT trap by itself
  trap 'exit 129' HUP
  # what an earlier run left unpacking, cut short (up to 0.9 GB each)
  rm -rf -- "${cache:?}"/unpack.*
  if [[ ! -f ${archive} ]]; then
    curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 8 --retry-all-errors "${CURL_BOUNDS[@]}" --output "${archive}.part" \
      -- "https://github.com/mstorsjo/llvm-mingw/releases/download/${MINGW_VERSION}/${name}" || die "download failed: ${name}"
    mv -f -- "${archive}.part" "${archive}" || die "cannot keep ${name}"
  fi
  # GNU's sha256sum or macOS's shasum: the digest alone is compared, as the two print and check differently
  actual="$({ command -v sha256sum >/dev/null && sha256sum -- "${archive}" || shasum -a 256 -- "${archive}"; } | cut -d ' ' -f 1)"
  [[ ${actual} =~ ^[0-9a-f]{64}$ ]] || die "cannot read the sha256 of ${name}"
  if [[ ${actual} != "${sha}" ]]; then
    rm -f -- "${archive:?}"
    die "checksum mismatch: ${name}"
  fi
  if [[ ! -f ${dir}/.whole ]]; then
    unpack="$(mktemp -d "${cache}/unpack.XXXXXX")" || die "cannot make a folder to unpack ${name} in"
    tar -xJf - -C "${unpack}" <"${archive}" || die "cannot unpack ${name}"
    : >"${unpack}/${name%.tar.xz}/.whole" || die "${name} unpacked to no ${name%.tar.xz} folder"
    rm -rf -- "${dir:?}"
    mv -- "${unpack}/${name%.tar.xz}" "${dir}" || die "cannot move the unpacked ${name} into place"
    rm -rf -- "${unpack:?}"
  fi
  rmdir -- "${cache}/.lock" 2>/dev/null
  trap - EXIT
  "${dir}/bin/x86_64-w64-mingw32-clang" --version >/dev/null 2>&1 || die "the llvm-mingw compiler from ${name} doesn't run"
  printf '%s\n' "${dir}/bin"
}

# Copies a tool the toolchain image holds (SYLO_TOOLS_DIR) to the temp dir's top when its sha256 is the lock's; a different binary stops the run.
prebuilt_tool() {
  local tool="$1" version="$2" dir="${SYLO_TOOLS_DIR:-}" want got
  [[ -n ${dir} && -x ${dir}/${tool} ]] || return 1
  # The lock holds the sha256 of the binary each architecture's image carries. A host the lock does not name takes the checked download or build.
  want="$("${root}/tools/ci/toolchain.sh" get "tools.${tool}.binarySha256.$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m)" 2>/dev/null)" || return 1
  got="$(sha256sum -- "${dir}/${tool}")" || die "cannot hash ${dir}/${tool}"
  [[ ${got%% *} == "${want}" ]] || die "${dir}/${tool} is not the binary the toolchain lock pins (sha256 ${got%% *}, lock ${want})"
  [[ "$("${dir}/${tool}" --version 2>/dev/null)" == "${tool} ${version}" ]] || die "${dir}/${tool} matches the lock's hash but reports another version"
  cp -- "${dir}/${tool}" "${tmpdir}/${tool}"
}

# Builds cargo-vet from its crates.io source once per version into the cache, and copies the binary to the temp dir's top. Nothing builds until
# the .crate matches the pinned sha256, and --locked takes every dependency at the version and checksum the crate's own Cargo.lock pins. That
# graph is the tool's, not ours: pinned like a downloaded binary, it builds before cargo-deny and cargo-vet run and isn't held to them, and none
# of our crates builds in it. A build has no stable hash to check, so the cache keeps the binary by version; CI's cache starts empty every job.
install_vet() {
  local cache="$1/cargo-vet-${VET_VERSION}" name="cargo-vet-${VET_VERSION}.crate" exe="" archive found
  case "$(uname -s)" in MINGW* | MSYS*) exe=.exe ;; esac
  archive="${cache}/${name}"
  # The toolchain image holds cargo-vet, built once from this same pinned crate (tools/ci/toolchain/Containerfile): nothing builds in the job.
  if prebuilt_tool cargo-vet "${VET_VERSION}"; then return; fi
  if [[ ! -f ${cache}/bin/cargo-vet${exe} ]]; then
    mkdir -p -- "${cache}"
    if [[ ! -f ${archive} ]]; then
      curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 8 --retry-all-errors "${CURL_BOUNDS[@]}" --output "${archive}" -- \
        "https://static.crates.io/crates/cargo-vet/${name}" || die "download failed: ${name}"
    fi
    if ! printf '%s  %s\n' "${VET_CRATE_SHA256}" "${archive}" | sha256sum --check --strict --status; then
      rm -f -- "${archive:?}"
      die "checksum mismatch: ${name}"
    fi
    tar -xzf - -C "${tmpdir}" <"${archive}"
    log "building cargo-vet ${VET_VERSION} from its source, once for this version"
    cargo install --locked --quiet --path "${tmpdir}/cargo-vet-${VET_VERSION}" --root "${cache}" --target-dir "${tmpdir}/cargo-vet-target" ||
      die "cargo-vet ${VET_VERSION} failed to build"
  fi
  cp -- "${cache}/bin/cargo-vet${exe}" "${tmpdir}/"
  found="$("${tmpdir}/cargo-vet" --version)" || die "the cargo-vet built in ${cache} doesn't run"
  [[ ${found} == "cargo-vet ${VET_VERSION}" ]] || die "${cache} holds ${found}, not cargo-vet ${VET_VERSION}"
}

install_deny() {
  if prebuilt_tool cargo-deny "${DENY_VERSION}"; then return; fi
  install_tool cargo-deny "${DENY_VERSION}" deny_asset "https://github.com/EmbarkStudios/cargo-deny/releases/download/${DENY_VERSION}" \
    "$1/cargo-deny-${DENY_VERSION}"
}

# The one download of a workspace's crates (`cargo fetch --locked`). cargo retries a spurious network error itself (CARGO_NET_RETRY, from the lock); a
# timeout or a refusal that outlasts that, from crates.io's index or CDN, is waited out here a bounded number of times, as vet_published does. Any
# other failure (a checksum, a yanked or missing crate) ends it at once.
readonly FETCH_ATTEMPTS=3
readonly FETCH_PAUSE=20
fetch_crates() {
  local attempt=1 status=0 said="${tmpdir}/fetch.out"
  while :; do
    status=0
    cargo fetch --locked >"${said}" 2>&1 || status=$?
    cat -- "${said}" >&2
    if ((status == 0)); then return 0; fi
    if ! grep -q -i -e 'timed out' -e 'timeout' -e 'could not connect' -e 'failed to connect' -e 'could not resolve' -e 'connection reset' -e 'spurious network error' \
      -e 'SSL' -e 'HTTP/2 stream' -e '429' -e ' 50[0234]' -- "${said}"; then
      return "${status}"
    fi
    if ((attempt >= FETCH_ATTEMPTS)); then
      log "the crate registry did not answer cargo fetch ${attempt} times; giving up"
      return "${status}"
    fi
    log "the crate registry did not answer cargo fetch; trying again in $((FETCH_PAUSE * attempt)) seconds (attempt $((attempt + 1)) of ${FETCH_ATTEMPTS})"
    sleep "$((FETCH_PAUSE * attempt))"
    attempt=$((attempt + 1))
  done
}

# Runs the pinned binaries themselves: through `cargo vet`, cargo would prefer any cargo-vet in $CARGO_HOME/bin. CARGO names the cargo they call,
# as cargo does for its subcommands; the rustup proxy then picks the pinned toolchain. cargo-deny is named its config: without --config it
# would take the first deny.toml, .deny.toml or .cargo/deny.toml it finds from crypto/ upwards.
# Every cargo-vet run names its store, which wins over the one a manifest's [workspace.metadata.vet] or [package.metadata.vet] would name:
# the checks here read supply-chain/, so cargo-vet must too. The option goes last, as cargo-vet refuses it before a subcommand.
vet_store() {
  local store="$1"
  shift
  CARGO=cargo "${tmpdir}/cargo-vet" vet "$@" --store-path "${store}"
}
vet() { vet_store supply-chain "$@"; }
deny() { CARGO=cargo "${tmpdir}/cargo-deny" --config deny.toml "$@"; }

# --locked trusts imports.lock, which a PR can edit, so a forged entry there passes it. This vets a copy of the store against the audit sets as
# published now: it fails if no real audit backs a crate, and an audit the sets add later changes nothing.
# It is the one check that asks crates.io's API (the publisher of each crate a wildcard audit names, a request per crate), whose limit a CI run's
# jobs share when they start together: one job runs it (run_gates published), and a refusal for rate (429) is waited out, a bounded number of
# times, on a fresh copy of the store, as the run that was refused may have half-written it. So is a request that timed out or could not connect
# (a loaded runner's network stalls for seconds at a time). Any other failure ends it at once.
readonly VET_PUBLISHED_ATTEMPTS=4
readonly VET_PUBLISHED_PAUSE=30
vet_published() {
  local attempt=1 status=0 said="${tmpdir}/vet-published.out"
  while :; do
    rm -rf -- "${tmpdir}/supply-chain"
    cp -R -- supply-chain "${tmpdir}/supply-chain"
    status=0
    vet_store "${tmpdir}/supply-chain" >"${said}" 2>&1 || status=$?
    cat -- "${said}" >&2
    if ((status == 0)); then return 0; fi
    if ! grep -q -e '429 Too Many Requests' -e 'operation timed out' -e 'error sending request' -- "${said}"; then return "${status}"; fi
    if ((attempt >= VET_PUBLISHED_ATTEMPTS)); then
      log "crates.io refused or did not answer cargo-vet ${attempt} times; giving up"
      return "${status}"
    fi
    log "crates.io refused or did not answer cargo-vet; trying again in $((VET_PUBLISHED_PAUSE * attempt)) seconds (attempt $((attempt + 1)) of ${VET_PUBLISHED_ATTEMPTS})"
    sleep "$((VET_PUBLISHED_PAUSE * attempt))"
    attempt=$((attempt + 1))
  done
}

# Cargo merges config from every folder above the one it runs in, and from CARGO_HOME, so a .cargo/config.toml at the repository root (or
# further up) could change profiles, flags, sources or wrappers for these builds. crypto/'s own is refused too, in refuse_patches.
refuse_outside_config() {
  local dir parent file home found=()
  dir="$(cd .. && pwd -P)"
  while :; do
    for file in "${dir%/}/.cargo/config" "${dir%/}/.cargo/config.toml"; do
      if [[ -e ${file} ]]; then found+=("${file}"); fi
    done
    parent="$(dirname -- "${dir}")"
    if [[ ${parent} == "${dir}" ]]; then break; fi
    dir="${parent}"
  done
  home="${CARGO_HOME:-${HOME:?}/.cargo}"
  for file in "${home}/config" "${home}/config.toml"; do
    if [[ -e ${file} ]]; then found+=("${file}"); fi
  done
  if ((${#found[@]} > 0)); then die "Cargo config outside ${ws}/ would change these builds; move it aside: ${found[*]}"; fi
}

# An ERE for a TOML table header or dotted key whose first key is one of the names in $1, quoted or not: [patch.crates-io], "source".x = 1.
toml_key() { printf '%s(%s)%s' $'^[[:space:]]*(\\[+[[:space:]]*)?["\']?' "$1" $'["\']?[[:space:]]*([].=]|$)'; }

# [patch] or [replace] in the manifest, and source replacement or path overrides in Cargo config, build other code under a registry crate's
# name and version: Cargo.lock, the allowlist and cargo-vet would still see the crate they replace.
# - crypto/.cargo/config in any form is refused outright: a grep can't see a key spelled with a TOML unicode escape, or what `include` pulls
#   in from elsewhere. None is needed; one that is would come with a change to this check.
# - The manifest grep misses escaped keys too. A patch to a path or git crate then shows in Cargo.lock as a crate that is neither from
#   crates.io nor a workspace member, which `deps-check.ts cargo` refuses (it reads Cargo.lock only in the form cargo writes, so the entry
#   can't be hidden), and cargo-metadata's check after the fetch refuses again from cargo's own resolve. cargo-vet's run against the audit
#   sets as published refuses it a third time: it won't take a local crate under a crates.io crate's name.
refuse_patches() {
  local file found=()
  if grep -Eq -- "$(toml_key 'patch|replace')" Cargo.toml; then found+=("${ws}/Cargo.toml: [patch] or [replace]"); fi
  # Any case: on a case-insensitive file system cargo opens .cargo/Config.toml as its config.
  for file in .cargo/*; do
    if [[ -e ${file} && ${file,,} == .cargo/config* ]]; then found+=("${ws}/${file}: Cargo config"); fi
  done
  if ((${#found[@]} > 0)); then die "crates may come only from crates.io, as Cargo.lock names them; remove: ${found[*]}"; fi
}

# cargo-deny adds the licence exceptions of the first deny.exceptions.toml, .deny.exceptions.toml or .cargo/deny.exceptions.toml it finds in
# crypto/ or any folder above it, the repository root included, beside --config's. Only deny.toml may hold exceptions. A subshell, for the
# glob options; a bracketed letter makes each name a pattern, so nocaseglob finds it in any case, as a case-insensitive file system would.
refuse_deny_extras() (
  local dir parent found=()
  shopt -s nocaseglob nullglob
  dir="$(pwd -P)"
  while :; do
    found+=("${dir%/}"/[d]eny.exceptions.toml "${dir%/}"/.[d]eny.exceptions.toml "${dir%/}"/.[c]argo/[d]eny.exceptions.toml)
    parent="$(dirname -- "${dir}")"
    if [[ ${parent} == "${dir}" ]]; then break; fi
    dir="${parent}"
  done
  if ((${#found[@]} > 0)); then die "cargo-deny would take licence exceptions from outside ${ws}/deny.toml; remove: ${found[*]}"; fi
)

# Cargo and rustup take these from the environment, and each changes what a check sees or what a build makes: another toolchain, compiler,
# wrapper or linker, other flags, profiles, target folder or aliases (one could make `cargo clippy` a plain check), unstable features on a
# stable compiler, another Clippy config; and TAURI_CONFIG, which the desktop app's build merges into its config (another identity, CSP or
# capabilities). rust.sh sets what it needs itself, on the commands that need it. Windows reads names in any case.
refuse_environment() {
  local name found=()
  for name in $(compgen -e); do
    case ${name^^} in
      RUSTUP_TOOLCHAIN | RUSTC | RUSTC_WRAPPER | RUSTC_WORKSPACE_WRAPPER | RUSTC_BOOTSTRAP | RUSTDOC | RUSTFLAGS | RUSTDOCFLAGS | \
        CARGO_ENCODED_RUSTFLAGS | CARGO_ENCODED_RUSTDOCFLAGS | CARGO_BUILD_* | CARGO_PROFILE_* | CARGO_TARGET_* | CARGO_ALIAS_* | CLIPPY_CONF_DIR | \
        TAURI_CONFIG | SYLO_UPDATE_CHANNEL | SYLO_OWNER_UPDATE_FEED)
        found+=("${name}")
        ;;
    esac
  done
  if ((${#found[@]} > 0)); then die "the environment would change what these checks see or what the builds make; unset: ${found[*]}"; fi
}

# The toolchain: <workspace>/rust-toolchain.toml in exactly its pinned form, no rust-toolchain file beside it (rustup takes that over it), and
# rustup running what it pins, not a `rustup override` set for the workspace. Then cargo's workspace must be that one, whose Cargo.lock the
# gates read. Before any cargo command, and none runs another toolchain's code first. The desktop app's pin names crypto/'s release.
refuse_toolchain() {
  local here active located
  [[ ! -e rust-toolchain ]] || die "${ws}/rust-toolchain would replace the toolchain ${ws}/rust-toolchain.toml pins; remove it"
  here="$(native_path "$(pwd -P)")"
  py toolchain "${here}" || die "${ws}/rust-toolchain.toml isn't in its pinned form"
  if [[ ${ws} != crypto && "$(grep -E '^channel = ' rust-toolchain.toml)" != "$(grep -E '^channel = ' "${root}/crypto/rust-toolchain.toml")" ]]; then
    die "${ws}/rust-toolchain.toml pins another release than crypto/rust-toolchain.toml; a bump changes both"
  fi
  active="$(rustup show active-toolchain)" || die "rustup show active-toolchain failed"
  py toolchain "${here}" "${active}" || die "rustup doesn't run the toolchain ${ws}/rust-toolchain.toml pins"
  located="$(cargo locate-project --workspace --message-format plain)" || die "cargo locate-project failed"
  py workspace "${here}" "${located}" || die "cargo's workspace isn't ${ws}/"
}

py() { python3 -I "${root}/tools/ci/rust_checks.py" "$@"; }
# Prints a provisioning profile's plist, after checking its CMS signature against Apple Root CA (tools/ci/apple-root-ca.pem, public). Not
# "security cms -D", which needs a default keychain the runner doesn't have and doesn't check the digest, so it decodes a tampered profile.
profile_plist() { openssl smime -inform DER -verify -CAfile "${root}/tools/ci/apple-root-ca.pem" -purpose any -in "$1" -out "$2" >/dev/null 2>&1; }
cargo_home() { printf '%s\n' "${CARGO_HOME:-${HOME:?}/.cargo}"; }
rustup_home() { printf '%s\n' "${RUSTUP_HOME:-${HOME:?}/.rustup}"; }
# A path as the toolchain sees it: on Windows, Git Bash's /c/x is C:\x to rustc.
native_path() {
  if [[ -n $1 ]] && command -v cygpath >/dev/null; then cygpath -w -- "$1"; else printf '%s\n' "$1"; fi
}

# A pass of the crate gates, kept for the workspace's builds (the module's and the mobile binding's, or the desktop app's): the sha256 of each
# file the gates read, Cargo.lock first, every Cargo.toml at any depth, the toolchain's pin, and the scripts that ran them; and the sources of
# every path crate outside the workspace that it links (the desktop app's crypto core, under crypto/), so a change there runs its gates and
# checks again. A build refuses unless the files are still what passed here, so nothing compiles our graph from crates, sources, or with
# checks, the gates haven't seen.
readonly STAMP=target/gates.sha256
gate_inputs() {
  local manifests linked
  manifests="$(py manifests .)" && linked="$(py linked .)" || return 1
  # Python on Windows ends its lines with CRLF. ${up} is the repository's root from the workspace.
  printf '%s\n' Cargo.lock "${manifests//$'\r'/}" rust-toolchain.toml deny.toml supply-chain/audits.toml supply-chain/config.toml \
    supply-chain/imports.lock "${up}/tools/deps.allowlist.json" "${up}/pnpm-workspace.yaml" "${up}/tools/ci/rust.sh" "${up}/tools/ci/rust_checks.py" \
    "${up}/tools/src/deps-check.ts"
  # The release guard's list, which only crypto/ has: a release module builds on the list the gates' pass saw.
  if [[ ${ws:-} == crypto ]]; then printf '%s\n' supply-chain/accepted-exemptions.toml; fi
  if [[ -n ${linked} ]]; then printf '%s\n' "${linked//$'\r'/}"; fi
}
gate_sums() {
  local inputs
  inputs="$(gate_inputs)" || return 1
  mapfile -t inputs <<<"${inputs}"
  sha256sum -- "${inputs[@]}"
}
write_stamp() { mkdir -p -- target && gate_sums >"${STAMP}"; }
stamp_matches() {
  local sums
  if [[ ! -f ${STAMP} ]]; then
    log "the crate gates haven't passed here: run tools/ci/rust.sh gates (or all of it) first"
    return 1
  fi
  sums="$(gate_sums)" || return 1
  if [[ "$(<"${STAMP}")" != "${sums}" ]]; then
    log "Cargo.lock or another file the crate gates read changed since they passed here: run tools/ci/rust.sh gates again"
    return 1
  fi
}

# Panic locations name source files, so the module would carry the folders it was built from: the repository, the crates under CARGO_HOME,
# the standard library under RUSTUP_HOME. Encoded flags (0x1f between them) reach every crate of the build and may hold spaces; flags after
# `cargo rustc --` reach only the last crate. Of several matching prefixes rustc takes the last, so the outermost folder comes first.
remap_flags() {
  local IFS=$'\x1f'
  local flags=(
    "--remap-path-prefix=$(native_path "${root}")=sylo"
    "--remap-path-prefix=$(native_path "$(cargo_home)")=cargo-home"
    "--remap-path-prefix=$(native_path "$(rustup_home)")=rustup-home"
  )
  printf '%s' "${flags[*]}"
}

# Fails when a built module holds a path under the repository, CARGO_HOME, RUSTUP_HOME or HOME, in any spelling.
module_paths() {
  py paths "$1" "$(native_path "${root}")" "$(native_path "$(cargo_home)")" "$(native_path "$(rustup_home)")" "$(native_path "${HOME:-}")"
}

# The WebAssembly module's builds, into crypto/wasm/dist/wasm: the release module every Worker, the web app and the tools load, with the
# `workers` feature, which leaves out the calls a key page makes with a web device's talk handle and its store of chats (a chat's reading side,
# which no Worker makes); the key page's, the build without it, which has them; and with `all` the test build with the core's vector
# dispatcher and test-only inputs. Each a cdylib alone, so LTO applies; a 128 KiB stack, as every instance's memory starts with it and the
# core recurses at most 32 deep (crypto/wasm/src/tape.rs).
readonly WASM_STACK=131072
# Fails unless a shipped artifact holds only the key page origins rule 249 fixes: staging's and production's, and no other `https://keys.*.sylo.im`. A
# dev build names its owner's origin in SYLO_DEV_KEY_ORIGIN and then holds that and production's instead (the rule itself is tools/ci/key-origins.sh, which
# reads no environment). Arguments: the artifacts.
only_key_origins() {
  local mode=(--store)
  if [[ -n ${SYLO_DEV_KEY_ORIGIN:-} ]]; then mode=(--dev "${SYLO_DEV_KEY_ORIGIN}"); fi
  "${root}/tools/ci/key-origins.sh" "${mode[@]}" "$@"
}

# One build of the module, copied to dist/wasm as $2. Arguments: --locked or --frozen, the file's name, then cargo's feature options, if any.
build_one_wasm() {
  local out="${root}/crypto/wasm/dist/wasm" built=target/wasm32-unknown-unknown/wasm/sylo_crypto_wasm.wasm lock="$1" name="$2" flags
  flags="$(remap_flags)" || return 1
  CARGO_ENCODED_RUSTFLAGS="${flags}" cargo rustc "${lock}" -p sylo-crypto-wasm --target wasm32-unknown-unknown --profile wasm --crate-type cdylib \
    "${@:3}" -- -C "link-arg=-zstack-size=${WASM_STACK}" &&
    cp -- "${built}" "${out}/${name}" && module_paths "${out}/${name}"
}

# What the modules are built from, as one sha256: crypto/ but its build output (as copy_inputs copies it) and the scripts that build them.
# Run from crypto/.
module_inputs() {
  {
    find . \( -name target -o -name node_modules -o -name dist \) -prune -o -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum --
    (cd -- "${root}" && sha256sum -- tools/ci/rust.sh tools/ci/rust_checks.py tools/ci/key-origins.sh tools/ci/toolchain.sh tools/ci/toolchain/lock.json)
  } | sha256sum
}

# The release modules a build replaces must be the ones it makes when dist/wasm says they were built from these same inputs (its
# inputs.sha256, which each build writes): this checks a module put there by another build, such as a cache's, against these inputs, the key
# page's included. A build of other inputs replaces them as it may. Arguments: dist/wasm, the inputs' sum, then what to do (`before` prints
# the modules' sums to keep, `after` compares the kept sums, given after it, with the new modules').
same_inputs_modules() {
  local out="$1" from="$2" name sum
  case "$3" in
    before)
      if [[ ! -f ${out}/inputs.sha256 || "$(<"${out}/inputs.sha256")" != "${from}" ]]; then return 0; fi
      for name in sylo_crypto.wasm sylo_crypto_key_page.wasm; do
        if [[ -f ${out}/${name} ]]; then printf '%s %s\n' "${name}" "$(sha256sum <"${out}/${name}")"; fi
      done
      ;;
    after)
      while read -r name sum; do
        [[ -n ${name} ]] || continue
        if [[ "$(sha256sum <"${out}/${name}")" != "${sum}" ]]; then
          log "${out}/${name} isn't the module these inputs build: another build of the same inputs (a cache's?) left other bytes there"
          return 1
        fi
      done <<<"$4"
      ;;
  esac
}

build_wasm() {
  local out="${root}/crypto/wasm/dist/wasm" lock="$1" which="${2:-all}" from kept
  stamp_matches || return 1
  mkdir -p -- "${out}"
  from="$(module_inputs)" && kept="$(same_inputs_modules "${out}" "${from}" before)" || return 1
  # A build that ships finds only the release modules here, never a test build left by an earlier one.
  rm -f -- "${out}/sylo_crypto.wasm" "${out}/sylo_crypto_key_page.wasm" "${out}/sylo_crypto_vectors.wasm" "${out}/inputs.sha256"
  build_one_wasm "${lock}" sylo_crypto.wasm --features workers && only_key_origins "${out}/sylo_crypto.wasm" || return 1
  build_one_wasm "${lock}" sylo_crypto_key_page.wasm && only_key_origins "${out}/sylo_crypto_key_page.wasm" || return 1
  same_inputs_modules "${out}" "${from}" after "${kept}" && printf '%s\n' "${from}" >"${out}/inputs.sha256" || return 1
  if [[ ${which} != all ]]; then return 0; fi
  build_one_wasm "${lock}" sylo_crypto_vectors.wasm --features vectors
}

# The release modules once more, from a copy of their inputs at another path with nothing built there, must be the bytes this checkout built:
# a signature on the key page vouches for CI's key page module only because the signer's own build of the commit is the same file
# (apps/keys/SIGNING.md), and the Hub's signer pins the Workers' one the same way. Measured: on one host triple the path, the toolchain's
# folders, the user and an earlier build change nothing; this holds a change that would.
module_repeats() {
  local copy="${tmpdir}/repeat-copy" built="${root}/crypto/wasm/dist/wasm/sylo_crypto.wasm" rebuilt first again
  local key_page="${root}/crypto/wasm/dist/wasm/sylo_crypto_key_page.wasm" key_page_again key_page_first
  rebuilt="${copy}/crypto/wasm/dist/wasm/sylo_crypto.wasm"
  key_page_again="${copy}/crypto/wasm/dist/wasm/sylo_crypto_key_page.wasm"
  first="$(sha256sum <"${built}")" && key_page_first="$(sha256sum <"${key_page}")" || return 1
  copy_inputs "${copy}" && (cd -- "${copy}/crypto" && write_stamp) || return 1
  # Two files each, and the second not there until the copy builds it: one module hashed twice would pass whatever the build did.
  if [[ -e ${rebuilt} || ${rebuilt} -ef ${built} || -e ${key_page_again} || ${key_page_again} -ef ${key_page} ]]; then
    log "the copy at ${copy} already holds a module, or is this checkout: nothing would be built again"
    return 1
  fi
  if ! bash "${copy}/tools/ci/rust.sh" wasm shipped >"${tmpdir}/repeat.out" 2>&1; then
    tail -n 20 -- "${tmpdir}/repeat.out" >&2
    log "the release module didn't build again from a copy of its inputs"
    return 1
  fi
  again="$(sha256sum <"${rebuilt}")" || return 1
  if [[ ${first%% *} != "${again%% *}" ]]; then
    log "the release module isn't repeatable: sha256 ${first%% *} here, ${again%% *} built again from a clean copy at ${copy}"
    return 1
  fi
  again="$(sha256sum <"${key_page_again}")" || return 1
  if [[ ${key_page_first%% *} != "${again%% *}" ]]; then
    log "the key page's release module isn't repeatable: sha256 ${key_page_first%% *} here, ${again%% *} built again from a clean copy at ${copy}"
    return 1
  fi
  log "the release module, built twice from these inputs: sha256 ${first%% *}"
  log "the key page's release module, built twice from these inputs: sha256 ${key_page_first%% *}"
}

# The test-only inputs (crypto objects spec, rule 17) live behind the core's test-inputs feature; no release build may turn it on. Cargo's own
# feature resolution for each shipped build, dev-dependencies left out, must not list it among the core's features. Only the inverted tree
# names the features a package's own [features] turn on in a dependency. An entry is a package and a target, and the features its build
# turns on, if any: the Workers' module is the module with `workers`.
no_test_inputs() {
  local package target features tree failed=0
  local -a with
  for package in sylo-crypto-core:x86_64-unknown-linux-gnu sylo-crypto-core:wasm32-unknown-unknown sylo-crypto-wasm:wasm32-unknown-unknown \
    sylo-crypto-wasm:wasm32-unknown-unknown:workers sylo-crypto-mobile:aarch64-linux-android sylo-crypto-mobile:aarch64-apple-ios \
    sylo-crypto-native:aarch64-apple-darwin sylo-crypto-native:x86_64-pc-windows-msvc sylo-crypto-native:x86_64-unknown-linux-gnu; do
    target="${package#*:}" features="" with=()
    if [[ ${target} == *:* ]]; then features="${target#*:}" target="${target%%:*}" with=(--features "${features}"); fi
    tree="$(cargo tree --frozen -e features,no-dev -i sylo-crypto-core -p "${package%%:*}" --target "${target}" "${with[@]}" --prefix none)" || return 1
    if grep -q 'feature "test-inputs"' <<<"${tree}"; then
      log "${package%%:*} for ${target}${features:+ with ${features}} builds with test-inputs"
      failed=1
    fi
  done
  return "${failed}"
}

# The packages that ship: the module, the native instance (the mobile binding's, and the desktop app's through a path dependency), the mobile
# binding, and the core they all build. The desktop app's workspace ships its one package.
readonly SHIPPED=(sylo-crypto-core sylo-crypto-mobile sylo-crypto-native sylo-crypto-wasm)
readonly DESKTOP_SHIPPED=(sylo-desktop)

# What the shipped packages build from, for every target, into a file: their normal and build dependencies, since build scripts and proc
# macros run in the build and shape what it makes. Dev-dependencies and the vector loader stay out; their crates need only safe-to-run.
shipped_graph() {
  local package args=()
  for package in "${shipped[@]}"; do args+=(-p "${package}"); done
  cargo tree --frozen -e no-dev --target all "${args[@]}" --prefix none --format '{p}' >"$1"
}

# cargo-vet's policy, read with a TOML parser: every crate the shipped packages build from must need safe-to-deploy, and no criterion of our
# own or of an import's may stand in for it. Part of the gates, as it holds today; the release guard runs it again.
vet_policy() { shipped_graph "${tmpdir}/shipped" && py policy supply-chain "${tmpdir}/shipped" "${shipped[@]}"; }

# The release guard: nothing ships on an exemption in place of a safe-to-deploy audit, but the ones supply-chain/accepted-exemptions.toml
# lists (crypto/README.md). Arguments: a store, cargo-vet's JSON verdict on it and the shipped graph. The verdict says which crates an
# exemption vets, under whatever criterion, and those must be exactly the list's: one more fails, and so does an entry nothing stands on.
# The policy check refuses a store that asks less than safe-to-deploy, which would let safe-to-run audits ship once the exemptions are gone.
release_guard() {
  local failed=0
  py policy "$1" "$3" "${shipped[@]}" || failed=1
  py accepted "$1" "$2" "$3" || failed=1
  return "${failed}"
}
# The guard on this workspace's own store. Argument: a folder for its files, the temp dir's top by default.
release_guard_here() {
  local out="${1:-${tmpdir}}"
  shipped_graph "${out}/shipped" && vet --locked --output-format json >"${out}/verdict.json" &&
    release_guard supply-chain "${out}/verdict.json" "${out}/shipped"
}

# A copy of what the gates read and of what the module's builds check, for the tests that change it: the scripts, and crypto/ without its
# build output, with the lock and its script, so a copy's rust.sh checks this machine against the real pin. Argument: the folder to make, which then holds tools/ and crypto/ as the repository does.
copy_inputs() {
  local dest="$1"
  mkdir -p -- "${dest}/tools/ci/toolchain" "${dest}/tools/src" "${dest}/crypto" &&
    cp -- "${root}/tools/ci/rust.sh" "${root}/tools/ci/rust_checks.py" "${root}/tools/ci/key-origins.sh" "${root}/tools/ci/toolchain.sh" "${dest}/tools/ci/" &&
    cp -- "${root}/tools/ci/toolchain/lock.json" "${dest}/tools/ci/toolchain/" &&
    cp -- "${root}/tools/src/deps-check.ts" "${dest}/tools/src/" &&
    cp -- "${root}/tools/deps.allowlist.json" "${dest}/tools/" &&
    cp -- "${root}/pnpm-workspace.yaml" "${dest}/" &&
    tar -cf - --exclude=./target --exclude=node_modules --exclude=dist . | tar -xf - -C "${dest}/crypto"
}

# The release guard's own test. Reviews got past the guard with nine stores, made here from the real one. Two were the store cargo-vet was
# given: a criterion implying safe-to-deploy to exempt under, and safe-to-run policies. Each must pass cargo-vet, fail the guard, fail its
# policy check alone, and leave cargo-vet naming every exemption the real store's verdict names. Five more were given too, each made with
# cargo-vet's own commands, in which cargo-vet --locked vets every shipped crate fully: each must fail the policy check on the store's
# shape alone, with no network. A manifest named the other two (guard_refuses_redirects). Then the list of accepted exemptions: the guard
# must pass the real store, and refuse it with an exemption the list leaves out, and with an entry that is no exemption, saying which.
guard_refuses_bypasses() {
  local variant store exempt said failed=0
  shipped_graph "${tmpdir}/shipped" && vet --locked --output-format json >"${tmpdir}/real.json" &&
    py bypasses supply-chain "${tmpdir}/bypasses" >/dev/null && py acceptances supply-chain "${tmpdir}/acceptances" >/dev/null || return 1
  # Fails while any exemption is left, naming each; failing without a name is a broken check.
  if ! exempt="$(py exemptions "${tmpdir}/real.json" "${tmpdir}/shipped" 2>"${tmpdir}/exemptions.log")" && [[ -z ${exempt} ]]; then
    log "the release guard broke on the real store's verdict: $(<"${tmpdir}/exemptions.log")"
    return 1
  fi
  for variant in custom-criterion downgraded-policies; do
    store="${tmpdir}/bypasses/${variant}"
    if ! vet_store "${store}" --locked --output-format json >"${tmpdir}/${variant}.json"; then
      log "cargo-vet refuses the ${variant} store, so this no longer tries that bypass: tools/ci/rust_checks.py bypasses needs updating"
      failed=1
      continue
    fi
    if release_guard "${store}" "${tmpdir}/${variant}.json" "${tmpdir}/shipped" >/dev/null 2>&1; then
      log "the release guard passed the ${variant} store"
      failed=1
    fi
    if py policy "${store}" "${tmpdir}/shipped" "${shipped[@]}" >/dev/null 2>&1; then
      log "the release guard's policy check passed the ${variant} store"
      failed=1
    fi
    if [[ "$(py exemptions "${tmpdir}/${variant}.json" "${tmpdir}/shipped" 2>/dev/null)" != "${exempt}" ]]; then
      log "cargo-vet's verdict on the ${variant} store names other exemptions than on the real store"
      failed=1
    fi
  done
  # In these cargo-vet vets every shipped crate fully, with no network: only the policy check's reading of the store's shape refuses them.
  for variant in extra-import second-url unpublished wildcard-audits trust-forever; do
    store="${tmpdir}/bypasses/${variant}"
    # Sorts what bypasses added, as cargo-vet writes it and --locked requires.
    if ! vet_store "${store}" fmt || ! vet_store "${store}" --locked --output-format json >"${tmpdir}/${variant}.json" ||
      ! py exemptions "${tmpdir}/${variant}.json" "${tmpdir}/shipped" >/dev/null 2>&1; then
      log "cargo-vet doesn't vet every shipped crate fully in the ${variant} store, so this no longer tries that bypass:" \
        "tools/ci/rust_checks.py bypasses needs updating"
      failed=1
      continue
    fi
    if py policy "${store}" "${tmpdir}/shipped" "${shipped[@]}" >/dev/null 2>&1; then
      log "the release guard's policy check passed the ${variant} store"
      failed=1
    fi
    if release_guard "${store}" "${tmpdir}/${variant}.json" "${tmpdir}/shipped" >/dev/null 2>&1; then
      log "the release guard passed the ${variant} store"
      failed=1
    fi
  done
  if ! said="$(release_guard supply-chain "${tmpdir}/real.json" "${tmpdir}/shipped" 2>&1)"; then
    log "the release guard refuses the real store, whose exemptions must be exactly supply-chain/accepted-exemptions.toml's: ${said}"
    failed=1
  fi
  # cargo-vet reads no list, so the real store's verdict is each copy's too.
  guard_says unlisted-exemption "the shipped builds use it, and accepted-exemptions.toml doesn't list it" || failed=1
  guard_says stale-acceptance "which config.toml doesn't exempt" || failed=1
  guard_refuses_redirects "${exempt}" || failed=1
  if ((failed == 0)); then
    log "the release guard refuses all nine stores and a list that isn't exact, and passes the real store," \
      "whose $(grep -c . <<<"${exempt}" || true) shipped crates on an exemption are each accepted"
  fi
  return "${failed}"
}

# The guard on a copy of the store whose list isn't exact, which must refuse it for that. Arguments: the copy's name and what the guard says.
guard_says() {
  local said
  if said="$(release_guard "${tmpdir}/acceptances/$1" "${tmpdir}/real.json" "${tmpdir}/shipped" 2>&1)"; then
    log "the release guard passed the $1 store"
    return 1
  fi
  if [[ ${said} != *"$2"* ]]; then
    log "the release guard refused the $1 store, but not saying \"$2\": ${said}"
    return 1
  fi
}

# Two stores got past the guard when a manifest named them as cargo-vet's store ([workspace.metadata.vet]): cargo-vet vetted them while the
# checks read supply-chain/. In one every exemption became an imported audit nobody published, in the other a safe-to-run audit under
# safe-to-run policies. Named so by a copy of the workspace's manifest, each must still get cargo-vet alone to vet every shipped crate fully,
# or this tries nothing; the gates must refuse the manifest; and every cargo-vet run of this script must give the real store's verdict, which
# the guard holds to the list. Argument: the exemptions the real store's verdict names.
guard_refuses_redirects() {
  local exempt="$1" copy="${tmpdir}/redirect" variant said failed=0
  copy_inputs "${copy}" || return 1
  for variant in forged-imports lowered-audits; do
    # Sorts what bypasses added, as cargo-vet writes it and --locked requires.
    vet_store "${tmpdir}/bypasses/${variant}" fmt || return 1
    rm -rf -- "${copy}/crypto/redirected" && cp -R -- "${tmpdir}/bypasses/${variant}" "${copy}/crypto/redirected" &&
      { cat Cargo.toml && printf '\n[workspace.metadata.vet]\nstore = { path = "redirected" }\n'; } >"${copy}/crypto/Cargo.toml" || return 1
    redirected "${copy}/crypto" "${variant}" "${exempt}" || failed=1
  done
  # The gates refuse such a manifest themselves, for that alone, not only the check they run. The copy names the last store.
  if said="$(RUNNER_TEMP="${cache}" bash "${copy}/tools/ci/rust.sh" gates 2>&1)"; then
    log "the crate gates passed a manifest naming another cargo-vet store"
    failed=1
  elif [[ ${said} != *"error: failed: no cargo-vet store but supply-chain/. Nothing was compiled."* ]]; then
    log "the crate gates refused a manifest naming another cargo-vet store, but not for that alone: $(tail -n 3 <<<"${said}")"
    failed=1
  fi
  return "${failed}"
}

# One store a manifest names, tried in the copy. Arguments: the copy's crypto/, the store's name and the real store's exemptions. A subshell,
# for its cd.
redirected() (
  local variant="$2" exempt="$3" out="${tmpdir}/redirect-$2" failed=0
  cd -- "$1" && mkdir -p -- "${out}" || exit 1
  if ! CARGO=cargo "${tmpdir}/cargo-vet" vet --locked --output-format json >"${out}/alone.json" ||
    ! py exemptions "${out}/alone.json" "${tmpdir}/shipped" >/dev/null 2>&1; then
    log "cargo-vet alone no longer vets every shipped crate fully in the ${variant} store a manifest names, so this tries nothing"
    failed=1
  fi
  if ! cargo metadata --locked --offline --all-features --format-version 1 >"${out}/metadata.json" || py vet-metadata "${out}/metadata.json" >/dev/null; then
    log "the gates' manifest check passed a manifest naming the ${variant} store"
    failed=1
  fi
  if ! vet --locked --output-format json >"${out}/verdict.json" ||
    [[ "$(py exemptions "${out}/verdict.json" "${tmpdir}/shipped" 2>/dev/null)" != "${exempt}" ]]; then
    log "with a manifest naming the ${variant} store, cargo-vet's verdict here isn't the real store's"
    failed=1
  fi
  exit "${failed}"
)

# A build that ships runs `wasm shipped` or `wasm release`, never this full run, so this runs `wasm shipped` from a copy of its inputs. It
# must refuse with no pass of the gates, then after any file they read changed, a Cargo.toml added at any depth too, and then, with the gates'
# pass written for it, a build turning on the test-only inputs.
shipped_refuses() {
  local copy="${tmpdir}/shipped-copy" added=core/nested/deeper/Cargo.toml listed files file failed=0
  local -A tried=()
  copy_inputs "${copy}" || return 1
  shipped_says "${copy}" "the crate gates haven't passed here" "with no pass of the gates" || failed=1
  listed="$(cd -- "${copy}/crypto" && gate_inputs)" || return 1
  mapfile -t files <<<"${listed}"
  # What the stamp lists, and what it must cover whatever it lists.
  for file in "${files[@]}" Cargo.lock Cargo.toml rust-toolchain.toml ../tools/ci/rust.sh ../tools/ci/rust_checks.py ../tools/src/deps-check.ts "${added}"; do
    if [[ -n ${tried[${file}]:-} ]]; then continue; fi
    tried[${file}]=1
    (cd -- "${copy}/crypto" && write_stamp && mkdir -p -- "$(dirname -- "${file}")" && printf '\n' >>"${file}") || return 1
    shipped_says "${copy}" "changed since they passed here" "after ${file} changed" || failed=1
    if [[ ${file} == "${added}" ]]; then rm -f -- "${copy}/crypto/${file}"; else cp -- "${root}/crypto/${file}" "${copy}/crypto/${file}"; fi
  done
  sed -i -e 's/^sylo-crypto-core\.workspace = true$/sylo-crypto-core = { workspace = true, features = ["test-inputs"] }/' "${copy}/crypto/wasm/Cargo.toml"
  if ! grep -q 'features = \["test-inputs"\]' "${copy}/crypto/wasm/Cargo.toml"; then
    log "crypto/wasm/Cargo.toml no longer takes the core as this test expects, so it tries nothing"
    return 1
  fi
  (cd -- "${copy}/crypto" && write_stamp) || return 1
  shipped_says "${copy}" "a release build turns on the test-only inputs" "with the test-only inputs" || failed=1
  if ((failed == 0)); then log "a build that ships refuses without the gates' pass on its inputs, and with the test-only inputs"; fi
  return "${failed}"
}

# Runs `wasm shipped` in a copy, which must fail saying so. Arguments: the copy, what it must say, and when.
shipped_says() {
  local said
  if said="$(env "${@:4}" bash "$1/tools/ci/rust.sh" wasm shipped 2>&1)"; then
    log "wasm shipped built the module ${3}"
    return 1
  fi
  if [[ ${said} != *"$2"* ]]; then
    log "wasm shipped failed ${3}, but not saying \"$2\": ${said}"
    return 1
  fi
}

# Every run of rust.sh refuses, before it reads anything else, an environment, a toolchain pin or a workspace that would change what its
# checks see or what its builds make. Tried with `wasm shipped` from a copy of its inputs with no pass of the gates, so a run the refusal
# missed fails later, saying something else.
environment_refuses() {
  local copy="${tmpdir}/environment-copy" setting failed=0
  copy_inputs "${copy}" || return 1
  for setting in RUSTUP_TOOLCHAIN=stable RUSTC=rustc RUSTC_WRAPPER=sccache RUSTC_WORKSPACE_WRAPPER=clippy-driver RUSTC_BOOTSTRAP=1 RUSTDOC=rustdoc \
    RUSTFLAGS=-Copt-level=0 rustflags=-Copt-level=0 RUSTDOCFLAGS=-Dwarnings CARGO_ENCODED_RUSTFLAGS=-Copt-level=0 \
    CARGO_ENCODED_RUSTDOCFLAGS=-Dwarnings CARGO_BUILD_RUSTFLAGS=-Copt-level=0 CARGO_BUILD_WARNINGS=allow CARGO_PROFILE_WASM_OPT_LEVEL=0 \
    CARGO_TARGET_DIR=elsewhere CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS=-Copt-level=0 CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_LINKER=rust-lld \
    CARGO_ALIAS_CLIPPY=check CLIPPY_CONF_DIR=elsewhere TAURI_CONFIG={}; do
    shipped_says "${copy}" "unset: ${setting%%=*}" "with ${setting%%=*} set" "${setting}" || failed=1
  done
  printf '[toolchain]\nchannel = "1.99.0"\n' >"${copy}/crypto/rust-toolchain" || return 1
  shipped_says "${copy}" "crypto/rust-toolchain would replace" "with a crypto/rust-toolchain file" || failed=1
  rm -f -- "${copy}/crypto/rust-toolchain"
  # rustup running the release the file names, but because a `rustup override` for crypto/ says so. A stand-in for rustup says it, so the
  # test changes no setting of rustup's own.
  mkdir -p -- "${tmpdir}/overridden" &&
    printf '#!/usr/bin/env bash\nif [[ ${1:-} == show ]]; then echo "%s-x86_64-unknown-linux-gnu (directory override for '"'"'%s'"'"')"; exit 0; fi\nexec "%s" "$@"\n' \
      "$(sed -n -e 's/^channel = "\(.*\)"$/\1/p' rust-toolchain.toml)" "${copy}/crypto" "$(command -v rustup)" >"${tmpdir}/overridden/rustup" &&
    chmod +x -- "${tmpdir}/overridden/rustup" || return 1
  shipped_says "${copy}" "rustup doesn't run the toolchain crypto/rust-toolchain.toml pins" "under a rustup override" "PATH=${tmpdir}/overridden:${PATH}" ||
    failed=1
  # A toolchain at a path of the file's choosing, a channel naming no release, a target fewer.
  { cat rust-toolchain.toml && printf 'path = "/opt/rust"\n'; } >"${copy}/crypto/rust-toolchain.toml" || return 1
  shipped_says "${copy}" "crypto/rust-toolchain.toml isn't in its pinned form" "with a path toolchain" || failed=1
  for setting in 's/^channel = .*/channel = "stable"/' 's/^targets = .*/targets = []/'; do
    sed -e "${setting}" rust-toolchain.toml >"${copy}/crypto/rust-toolchain.toml" || return 1
    if cmp -s rust-toolchain.toml "${copy}/crypto/rust-toolchain.toml"; then
      log "crypto/rust-toolchain.toml isn't as this test expects (${setting} changed nothing), so it tries nothing"
      failed=1
    fi
    shipped_says "${copy}" "crypto/rust-toolchain.toml isn't in its pinned form" "after ${setting} in crypto/rust-toolchain.toml" || failed=1
  done
  cp -- rust-toolchain.toml "${copy}/crypto/rust-toolchain.toml" &&
    printf '[workspace]\nmembers = ["crypto"]\nresolver = "3"\n' >"${copy}/Cargo.toml" &&
    printf '[package]\nname = "elsewhere"\nversion = "0.0.0"\nedition = "2024"\n' >"${copy}/crypto/Cargo.toml" &&
    mkdir -p -- "${copy}/crypto/src" && : >"${copy}/crypto/src/lib.rs" || return 1
  shipped_says "${copy}" "cargo's workspace isn't crypto/" "with crypto/ a member of a workspace above it" || failed=1
  if ((failed == 0)); then log "every run refuses the environment's settings above, another toolchain pin, and a workspace above crypto/"; fi
  return "${failed}"
}

# Nothing in any source or manifest under crypto/ switches off a Clippy ban or hides code from Clippy (a clippy cfg, include!, #[path], a
# link), no member has a build script, and no Clippy config under crypto/ replaces clippy.toml for any package. Argument: what cargo
# metadata printed.
lint_escapes() {
  local failed=0
  py lint-escapes . || failed=1
  py build-scripts "$1" || failed=1
  py clippy-config . || failed=1
  return "${failed}"
}

# The scan's own test, in a copy: an expect of a group holding the bans in the vector loader's folder, which a crate reaches only by
# #[path], and a build script in the module, must each be refused by name. A subshell, for its cd.
lint_refuses() (
  local copy="${tmpdir}/lint-copy" said
  copy_inputs "${copy}" && cd -- "${copy}/crypto" || exit 1
  printf '//! A module the scan must read.\n#![expect(clippy::all, reason = "hidden")]\n' >vectors/hidden.rs &&
    printf 'fn main() {}\n' >wasm/build.rs &&
    cargo metadata --locked --offline --all-features --format-version 1 >"${tmpdir}/lint-metadata.json" || exit 1
  if said="$(lint_escapes "${tmpdir}/lint-metadata.json" 2>&1)"; then
    log "the scan passed an expect of clippy::all under vectors/ and a build script in the module"
    exit 1
  fi
  if [[ ${said} != *hidden.rs*"allows clippy::all"* || ${said} != *"build.rs is a build script"* ]]; then
    log "the scan failed, but didn't name both the expect under vectors/ and the module's build script: ${said}"
    exit 1
  fi
  log "the scan refuses an expect of clippy::all under vectors/ and a member's build script"
)

# Every Clippy run forbids the bans' lints: rustc then refuses any allow or expect of them, of a group holding them, or of whatever a
# macro or another file brings in (E0453), so no spelling the scan above misses can switch them off.
readonly FORBID=(-F clippy::disallowed_methods -F clippy::disallowed_types)

# Clippy over the workspace, every target and feature. Each shipped package's clippy_bans example calls what clippy.toml bans, and the run
# must flag each call and report nothing else (rust_checks.py clippy-bans). Cargo keeps a crate's Clippy verdict while its files are
# unchanged, even under a new Clippy config, so the examples are touched first.
clippy_bans() {
  touch -c -- core/examples/clippy_bans_core.rs mobile/examples/clippy_bans_mobile.rs native/examples/clippy_bans_native.rs \
    wasm/examples/clippy_bans_wasm.rs || return 1
  # The examples always fail, on their flagged calls; the messages decide, and cargo's own log shows only when they refuse.
  CARGO_BUILD_WARNINGS=warn cargo clippy --frozen --keep-going --workspace --all-targets --all-features --message-format json -- "${FORBID[@]}" \
    >"${tmpdir}/clippy.json" 2>"${tmpdir}/clippy.log" || true
  py clippy-bans clippy.toml "${tmpdir}/metadata.json" "${tmpdir}/clippy.json" sylo-crypto-core=clippy_bans_core sylo-crypto-mobile=clippy_bans_mobile \
    sylo-crypto-native=clippy_bans_native sylo-crypto-wasm=clippy_bans_wasm ||
    { tail -n 20 -- "${tmpdir}/clippy.log" >&2 && return 1; }
}

# Clippy over the modules as they ship: for wasm32, under their profile, with their features (`workers` for the Workers' module, none for the
# key page's), so code only a release build compiles (under cfg(not(debug_assertions)), or a feature the tests turn on) is linted too; the core
# builds in each as the module's dependency. The clippy_bans_shipped example calls each ban only under those cfgs, and each run must flag each
# call and report nothing else.
clippy_shipped() {
  local features
  local -a with
  for features in workers ""; do
    with=()
    if [[ -n ${features} ]]; then with=(--features "${features}"); fi
    touch -c -- wasm/examples/clippy_bans_shipped.rs || return 1
    CARGO_BUILD_WARNINGS=warn cargo clippy --frozen --keep-going -p sylo-crypto-wasm --target wasm32-unknown-unknown --profile wasm --lib "${with[@]}" \
      --example clippy_bans_shipped --message-format json -- "${FORBID[@]}" >"${tmpdir}/clippy-shipped.json" 2>"${tmpdir}/clippy-shipped.log" || true
    py clippy-bans clippy.toml "${tmpdir}/metadata.json" "${tmpdir}/clippy-shipped.json" sylo-crypto-wasm=clippy_bans_shipped ||
      { tail -n 20 -- "${tmpdir}/clippy-shipped.log" >&2 && return 1; }
  done
}

# Warnings fail these commands' builds, as Clippy's do; set per command, so a copy's own run of rust.sh inherits nothing.
denied() { CARGO_BUILD_WARNINGS=deny "$@"; }

# The proc macros the graph may build, each reviewed with its reason: a proc macro runs inside the compiler with the build's rights, as a build
# script does, so a new one fails here until this list changes in review.
readonly PROC_MACROS=(
  curve25519-dalek-derive # curve25519-dalek on x86_64: puts its AVX2 and AVX-512 IFMA vector backends under those target features
  serde_derive            # serde's derives: for the vector loader's JSON (tests only), and uniffi_macros' reading of uniffi.toml (build time)
  uniffi_internal_macros  # uniffi_meta's and uniffi_pipeline's derives, which uniffi_macros runs: the mobile binding's build time only
  uniffi_macros           # uniffi's #[uniffi::export], derives and setup_scaffolding!: the C ABI the mobile binding's generated bindings call
  zeroize_derive          # zeroize's Zeroize and ZeroizeOnDrop derives, which the crypto crates put on their secret types
)
# The desktop app's, through Tauri: what each is, who takes it, and where it runs (a proc macro always runs at build time; a crate no desktop
# target compiles is still in the graph cargo metadata reads).
readonly DESKTOP_PROC_MACROS=(
  bytemuck_derive              # Derive macros for bytemuck's traits; for bytemuck, through font-types and read-fonts of the PDF check (build time)
  cssparser-macros             # Procedural macros for cssparser; for cssparser (build time)
  curve25519-dalek-derive      # curve25519-dalek on x86_64: puts its AVX2 and AVX-512 IFMA vector backends under those target features; for the crypto core (build time)
  darling_macro                # Darling's proc macro for reading attributes in custom derives; for darling (build time)
  defmt-macros                 # Defmt macros; for defmt (never built for a desktop target)
  derive_more-impl             # Internal implementation of `derive_more` crate; for derive_more (build time)
  displaydoc                   # Derives Display from doc comments; for icu_collections, icu_locale_core, icu_properties and others (build time)
  dlopen2_derive               # Derive macros for the dlopen2 crate; for dlopen2 (build time, on Linux)
  foreign-types-macros         # An internal crate used by foreign-types; for foreign-types (build time, on macOS)
  futures-macro                # The futures-rs procedural macro implementations; for futures-util (build time)
  glib-macros                  # Rust bindings for the GLib library, proc macros crate; for glib (build time, on Linux)
  gtk3-macros                  # GTK 3's proc macros (gtk-rs 0.18); for gtk (build time, on Linux)
  jiff-static                  # Create static TimeZone values for Jiff (useful in core-only environments); for jiff (never built for a desktop target)
  jni-macros                   # Procedural macros for the jni crate; for jni 0.22, under rustls-platform-verifier (never built for a desktop target)
  jni-sys-macros               # Macros for jni-sys crate; for jni-sys (never built for a desktop target)
  num_enum_derive              # Num_enum's derives between enums and integers; for num_enum (never built for a desktop target)
  phf_macros                   # Macros to generate types in the phf crate; for phf (build time)
  proc-macro-error-attr        # Attribute macro for proc-macro-error crate; for proc-macro-error (build time, on Linux)
  ref-cast-impl                # Derive implementation for ref_cast::RefCast; for ref-cast (never built for a desktop target)
  rustversion                  # Conditional compilation according to rustc compiler version; for num_enum, wasm-bindgen (never built for a desktop target)
  schemars_derive              # Macros for #[derive(JsonSchema)], for use with schemars; for schemars (build time)
  serde_derive                 # Macros 1.1 implementation of #[derive(Serialize, Deserialize)]; for serde, serde_core, url (build time)
  serde_repr                   # Derive Serialize and Deserialize that delegates to the underlying repr of a C-like enum; for tauri (build time)
  serde_with_macros            # Proc-macro library for serde_with; for serde_with (build time)
  serialize-to-javascript-impl # Implementation detail of `serialize-to-javascript`; for serialize-to-javascript (build time)
  tao-macros                   # Proc macros for tao; for tao, wry (never built for a desktop target)
  tauri-macros                 # Macros for the tauri crate; for tauri (build time)
  thiserror-impl               # Implementation detail of the `thiserror` crate; for thiserror (build time)
  time-macros                  # Procedural macros for the time crate; for time (build time)
  wasm-bindgen-macro           # Definition of the `#[wasm_bindgen]` attribute, an internal dependency; for wasm-bindgen (never built for a desktop target)
  webview2-com-macros          # Macros which generate callback implementations for WebView2 COM APIs; for webview2-com (build time, on Windows)
  windows-implement            # The implement macro for the Windows crates; for windows-core (build time, on Windows)
  windows-interface            # The interface macro for the Windows crates; for windows-core (build time, on Windows)
  yoke-derive                  # Custom derive for the yoke crate; for yoke (build time)
  zerofrom-derive              # Custom derive for the zerofrom crate; for zerofrom (build time)
  zeroize_derive               # zeroize's Zeroize and ZeroizeOnDrop derives, which the crypto core's crates put on their secret types (build time)
  zerovec-derive               # Custom derive for the zerovec crate; for zerovec (build time)
)
reviewed_proc_macros() {
  local program found name failed=0
  # A package is a proc macro when one of its targets is of that kind. cargo metadata runs no build code.
  program='for (const p of JSON.parse(require("node:fs").readFileSync(0, "utf8")).packages)
    if (p.targets.some((t) => t.kind.includes("proc-macro"))) console.log(p.name);'
  found="$(cargo metadata --locked --offline --all-features --format-version 1 | node -e "${program}")" || return 1
  for name in ${found}; do
    if [[ " ${proc_macros[*]} " != *" ${name} "* ]]; then
      log "${name} is a proc macro missing from the reviewed list in tools/ci/rust.sh"
      failed=1
    fi
  done
  return "${failed}"
}

# Stops with the names of the checks that failed so far.
stop_if_failed() {
  local names
  if ((${#failed[@]} == 0)); then return 0; fi
  printf -v names '%s; ' "${failed[@]}"
  die "failed: ${names%; }$*"
}

# Runs one check, folded into a log group on GitHub, and records its name if it fails.
check() {
  local name="$1"
  shift
  if [[ ${GITHUB_ACTIONS:-} == true ]]; then printf '::group::%s\n' "${name}"; else log "== ${name}"; fi
  if ! "$@"; then failed+=("${name}"); fi
  if [[ ${GITHUB_ACTIONS:-} == true ]]; then printf '::endgroup::\n'; fi
}

# The crate gates, then the stamp of their pass. Nothing of our graph compiles in them. They run offline from the fetched sources, except the check
# against the audit sets as published, which asks crates.io for each crate's publisher and runs only given `published`: every job that builds the
# module needs the gates' pass, but a change's imports need that check once, and ten jobs asking at the start of a run were refused for rate (429).
run_gates() {
  local passed published="${1:-}"
  rm -f -- "${STAMP}"
  # The allowlist, sources, yanked versions and release age come first: neither cargo-deny nor cargo-vet looks at a path crate, and under a
  # cargo-vet trust entry an hour-old release would pass both, then run its build script here.
  command -v node >/dev/null || die "node not found: the crates' allowlist and release age run before anything is fetched"
  passed="$(node "${root}/tools/src/deps-check.ts" cargo "${ws}")" || die "the crates failed the allowlist or the release age. Nothing was fetched or compiled."
  # Exit 0 alone isn't a pass: a script that never ran its checks exits 0 too.
  [[ ${passed} == "deps:check: every crate in ${ws}/Cargo.lock is on "* ]] ||
    die "deps-check.ts exited 0 but didn't say the crates passed (printed: ${passed:-nothing}). Nothing was fetched or compiled."
  log "${passed}"
  install_deny "${cache}"
  install_vet "${cache}"

  # The only download of our crates' sources. Everything that compiles runs offline (--frozen) from the sources Cargo.lock pins.
  fetch_crates || die "cargo fetch failed"
  # Cargo's own reading of Cargo.lock against the one checked above, before any build code runs: a crate that reading missed, or a path crate
  # outside the workspace, stops here. metadata runs no build script.
  cargo metadata --locked --offline --all-features --format-version 1 >"${tmpdir}/metadata.json" || die "cargo metadata failed. Nothing was compiled."
  passed="$(node "${root}/tools/src/deps-check.ts" cargo-metadata "${ws}" <"${tmpdir}/metadata.json")" ||
    die "cargo's resolve holds a crate the checks above didn't see. Nothing was compiled."
  [[ ${passed} == "deps:check: cargo resolves only the crates ${ws}/Cargo.lock holds as read here"* ]] ||
    die "deps-check.ts exited 0 but didn't say cargo's resolve matched (printed: ${passed:-nothing}). Nothing was compiled."
  log "${passed}"
  check "proc macros, each reviewed" reviewed_proc_macros
  # Reads `cargo metadata` and the fetched sources, runs no build script, and downloads only the RustSec advisory database.
  check "cargo deny" deny --locked check
  check "no cargo-vet store but supply-chain/" py vet-metadata "${tmpdir}/metadata.json"
  check "cargo vet" vet --locked
  if [[ ${published} == published ]]; then check "cargo vet, against the audit sets as published" vet_published; fi
  check "cargo vet's policy: safe-to-deploy for every crate the shipped packages build from" vet_policy
  # A crate that isn't vetted, or that cargo-deny refuses, never compiles here: its build script or proc macro would run in this job, whose cache
  # main saves.
  stop_if_failed ". Nothing was compiled."
  write_stamp || die "cannot write ${ws}/${STAMP}"
}

# The mobile binding's builds, once the gates passed in the same place. `release`, and `vectors` (the test build, with the core's vector
# dispatcher and test-only inputs, for the check app), build the static libraries the phones' builds link: Android's, one per ABI, into
# crypto/mobile/android/src/main/jniLibs/<abi>/; iOS's, the device's and the simulator's, as one xcframework into crypto/mobile/build/. A
# static library links nothing, but ring (under the binding's HTTPS client) compiles C and assembly, with the NDK's clang at ANDROID_NDK_HOME
# for Android and Xcode's for iOS. `tests` builds the binding's tests and the native instance's (crypto/native, which the binding wraps) for
# the emulator (x86_64, linked with the NDK's clang) or the simulator, and lists them in target/mobile-tests-<platform>.txt for
# crypto/mobile/scripts/on-device.sh.
readonly ANDROID_ABIS=(arm64-v8a=aarch64-linux-android armeabi-v7a=armv7-linux-androideabi x86_64=x86_64-linux-android x86=i686-linux-android)
readonly IOS_TARGETS=(aarch64-apple-ios aarch64-apple-ios-sim)
# The lowest Android API the app supports (React Native's minSdk), which the tests' linker targets.
readonly ANDROID_API=24

# One static library of the binding for a target. Arguments: the target, then cargo's extra arguments (the test build's feature).
mobile_static() {
  local target="$1" flags
  shift
  flags="$(remap_flags)" || return 1
  with_c_compiler "${target}" env CARGO_ENCODED_RUSTFLAGS="${flags}" cargo rustc --frozen -p sylo-crypto-mobile --target "${target}" --release --lib \
    --crate-type staticlib "$@" && module_paths "target/${target}/release/libsylo_crypto_mobile.a"
}

# The NDK's tools on this machine's host: clang for an Android target at ANDROID_API (argument: the target), or llvm-ar (argument: ar).
ndk_tool() {
  local host suffix="" exe="" bin
  case "$(uname -s)" in
    Linux) host=linux-x86_64 ;;
    Darwin) host=darwin-x86_64 ;;
    MINGW* | MSYS*) host=windows-x86_64 suffix=.cmd exe=.exe ;;
    *) die "no NDK host for $(uname -s)" ;;
  esac
  bin="${ANDROID_NDK_HOME:?the builds for Android compile and link with the NDK at ANDROID_NDK_HOME}/toolchains/llvm/prebuilt/${host}/bin"
  if [[ $1 == ar ]]; then
    printf '%s\n' "${bin}/llvm-ar${exe}"
  else
    # The NDK names its 32-bit ARM clang for armv7a, the Rust target for armv7.
    printf '%s\n' "${bin}/${1/#armv7-/armv7a-}${ANDROID_API}-clang${suffix}"
  fi
}

# Runs a command with the C compiler set for a target's C (ring's), and cc's flags for it: no debug info and the paths rustc remaps
# remapped, so no library holds a path of the machine that built it. A path holding a space can't be one of cc's flags; module_paths checks.
with_c_compiler() {
  local target="$1" variable path cflags="-g0" compiler archiver
  shift
  variable="${target//-/_}"
  for path in "$(native_path "${root}")=sylo" "$(native_path "$(cargo_home)")=cargo-home" "$(native_path "$(rustup_home)")=rustup-home"; do
    if [[ ${path} != *[[:space:]]* ]]; then cflags+=" -ffile-prefix-map=${path}"; fi
  done
  if [[ ${target} != *-linux-android* ]]; then
    env "CFLAGS_${variable}=${cflags}" "$@"
    return
  fi
  compiler="$(ndk_tool "${target}")" && archiver="$(ndk_tool ar)" || return 1
  [[ -f ${compiler} && -f ${archiver} ]] || die "no NDK clang or llvm-ar at ${compiler%/*}"
  env "CC_${variable}=$(native_path "${compiler}")" "AR_${variable}=$(native_path "${archiver}")" "CFLAGS_${variable}=${cflags}" "$@"
}

# The binding's test binaries and the native instance's, for the emulator or the simulator, listed one per line. Argument: the platform.
mobile_tests() {
  local target list="target/mobile-tests-$1.txt" linker
  case $1 in
    android)
      target=x86_64-linux-android
      linker="$(ndk_tool "${target}")" || return 1
      [[ -f ${linker} ]] || die "no NDK clang at ${linker}"
      with_c_compiler "${target}" env CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER="$(native_path "${linker}")" cargo test --frozen --no-run \
        -p sylo-crypto-mobile -p sylo-crypto-native --target "${target}" --message-format json >"${tmpdir}/tests.json" || return 1
      ;;
    ios)
      target=aarch64-apple-ios-sim
      with_c_compiler "${target}" cargo test --frozen --no-run -p sylo-crypto-mobile -p sylo-crypto-native --target "${target}" --message-format json \
        >"${tmpdir}/tests.json" || return 1
      ;;
  esac
  python3 -I -c 'import json, sys
for line in sys.stdin:
    message = json.loads(line)
    if message.get("reason") == "compiler-artifact" and message.get("profile", {}).get("test") and message.get("executable"):
        print(message["executable"])' <"${tmpdir}/tests.json" >"${list}" || return 1
  [[ -s ${list} ]] || die "no test binaries for $1"
  log "the binding's tests for $1, in crypto/${list}:"
  cat -- "${list}" >&2
}

# Fails when a release library holds a test-only operation's name: the vector dispatcher, or the card store's two calls that give the card
# back (crypto objects spec, rule 161), which only the test-only inputs compile in. Argument: the library.
no_test_only_calls() {
  local name
  for name in vectors.run card_request card_answer; do
    if grep -a -q -F -- "${name}" "$1"; then
      log "$1 holds ${name}: a release library carries no test-only operation"
      return 1
    fi
  done
}

build_mobile() {
  local platform="$1" which="$2" out pair libraries=()
  [[ ${platform} == android || ${platform} == ios ]] || die "no mobile platform named ${platform}: android or ios"
  [[ ${which} == release || ${which} == vectors || ${which} == tests ]] || die "no mobile build named ${which}: release, vectors or tests"
  stamp_matches || die "no mobile build without a pass of the crate gates on these inputs"
  if [[ ${which} == tests ]]; then
    mobile_tests "${platform}" || die "the binding's tests didn't build"
    return
  fi
  local features=()
  if [[ ${which} == vectors ]]; then
    features=(--features vectors)
  else
    no_test_inputs || die "a release build turns on the test-only inputs"
  fi
  if [[ ${platform} == android ]]; then
    out="${root}/crypto/mobile/android/src/main/jniLibs"
    rm -rf -- "${out}"
    for pair in "${ANDROID_ABIS[@]}"; do
      mobile_static "${pair#*=}" "${features[@]}" && { [[ ${which} != release ]] || { no_test_only_calls "target/${pair#*=}/release/libsylo_crypto_mobile.a" && only_key_origins "target/${pair#*=}/release/libsylo_crypto_mobile.a"; }; } &&
        mkdir -p -- "${out}/${pair%%=*}" &&
        cp -- "target/${pair#*=}/release/libsylo_crypto_mobile.a" "${out}/${pair%%=*}/" || die "the binding's build for ${pair%%=*} failed"
    done
  else
    out="${root}/crypto/mobile/build/SyloCryptoMobile.xcframework"
    rm -rf -- "${out}"
    for pair in "${IOS_TARGETS[@]}"; do
      mobile_static "${pair}" "${features[@]}" && { [[ ${which} != release ]] || { no_test_only_calls "target/${pair}/release/libsylo_crypto_mobile.a" && only_key_origins "target/${pair}/release/libsylo_crypto_mobile.a"; }; } ||
        die "the binding's build for ${pair} failed"
      libraries+=(-library "target/${pair}/release/libsylo_crypto_mobile.a")
    done
    xcodebuild -create-xcframework "${libraries[@]}" -output "${out}" >&2 || die "xcodebuild couldn't make the xcframework"
  fi
  log "the mobile binding's ${which} build for ${platform} is in ${out}"
}

# `wasm`: the module's builds alone, for a build that ships it (a Dockerfile's), once the gates passed in the same place. Staging builds
# run `shipped`; production builds run `release`, which runs the release guard first, and production deploys `guard` before that.
build_module() {
  local which="$1"
  [[ ${which} == all || ${which} == shipped || ${which} == release ]] || die "no module build named ${which}: all, shipped or release"
  stamp_matches || die "no module without a pass of the crate gates on these inputs"
  if [[ ${which} == release ]]; then
    install_vet "${cache}"
    release_guard_here || die "no release module while the release guard refuses"
  fi
  no_test_inputs || die "a release build turns on the test-only inputs"
  build_wasm --locked "${which}" || die "the module's build failed"
}

# The release channels' builds (design section 6). `--channel <staging|production> --run <n>` after a mode names one: its identity comes from
# tauri.<channel>.json over tauri.conf.json (identifier, name, binary, icon), its versions from the crate's and the run's number, or for production the
# release's own, its tag's, which the release workflow hands on in SYLO_DESKTOP_RELEASE_VERSION (`desktop
# version` prints them), and its build compiles both in, as Tauri reads the overlay and version from TAURI_CONFIG. Without them a build is a
# developer's: tauri.conf.json's identity, the crate's version. `--owner <name>`, without a channel, is a developer's build for an owner's
# personal dev environment (docs/ops/dev-environment.md): the owner's identity (`im.sylo.desktop.<owner>`, `Sylo <Owner>`,
# `sylo-desktop-<owner>`) in TAURI_CONFIG, no updater, and SYLO_EDGE_URL names its edge. Every step after the build refuses an app built for
# another channel, owner or run.
channel=""
ownerfeed=""
run=""
owner=""
target=""
universal=0
devfeed=0
from=""
declare -A facts=()
# The file beside each build that says what it was built as, which bundle, dmg and installers compare with what they're asked to make.
readonly BUILT_AS=sylo-desktop.built
# Where the installers, the DMG and the updater's archive land, each named <name>_<semver>_<arch> with the name's spaces as dashes.
readonly INSTALLERS=target/installers

# The system this runs on, as the channel's facts name it.
desktop_system() {
  case "$(uname -s)" in
    Darwin) printf 'macos\n' ;;
    MINGW* | MSYS*) printf 'windows\n' ;;
    Linux) printf 'linux\n' ;;
    *) die "the desktop app builds on macOS, Windows and Linux, not $(uname -s)" ;;
  esac
}

# Reads a mode's options, each one the mode takes: `--channel <c> --run <n>` (both or neither, both for version and installers), `--owner
# <name>` for an owner's build (build and bundle, never with a channel), `--target <triple>` for build, `--universal` for bundle. `--dev-feed`
# (build, a Mac, never in CI) compiles in the `dev-feed` feature, which lets a proof build read its update feed from a loopback address in
# SYLO_DEV_UPDATE_FEED; every other build is checked to hold no trace of it.
desktop_options() {
  local mode="$1"
  shift
  while (($# > 0)); do
    # An option that takes a value must have one, or the shift below would end the script before it said so.
    case "$1" in --channel | --run | --owner | --owner-feed | --target | --from) (($# >= 2)) || die "desktop ${mode}: $1 needs a value" ;; esac
    case "$1:${mode}" in
      --channel:version | --channel:build | --channel:bundle | --channel:dmg | --channel:updater-tarball | --channel:installers | --channel:notarize | \
        --channel:notarize-dmg)
        channel="${2:-}"
        shift
        ;;
      --run:version | --run:build | --run:bundle | --run:dmg | --run:updater-tarball | --run:installers | --run:notarize | --run:notarize-dmg)
        run="${2:-}"
        shift
        ;;
      --owner:build | --owner:bundle)
        owner="${2:-}"
        shift
        ;;
      --owner-feed:build)
        ownerfeed="${2:-}"
        shift
        ;;
      --target:build)
        target="${2:-}"
        [[ ${target} =~ ^(aarch64|x86_64)-(apple-darwin|pc-windows-msvc|unknown-linux-gnu)$ ]] || die "no target named '${target}' to build the app for"
        shift
        ;;
      --universal:bundle) universal=1 ;;
      --from:home-component)
        from="${2:-}"
        shift
        ;;
      --dev-feed:build) devfeed=1 ;;
      *) die "desktop ${mode} takes no option $1" ;;
    esac
    shift
  done
  if ((devfeed)); then
    [[ -z ${CI:-}${GITHUB_ACTIONS:-} ]] || die "--dev-feed is a developer's proof build and never runs in CI"
    [[ ${channel} == staging ]] || die "--dev-feed builds only for --channel staging"
  fi
  if [[ -n ${owner} ]]; then
    [[ -z ${channel} ]] || die "an owner's build takes no --channel: it is a developer's build"
    [[ -z ${run} || ${run} =~ ^[1-9][0-9]*$ ]] || die "an owner's --run is the dev build's number"
    [[ ${owner} =~ ^[a-z][a-z0-9]{1,20}$ ]] || die "an owner is 2 to 21 lowercase letters and digits, starting with a letter"
    if [[ ${mode} == build ]]; then
      [[ -n ${SYLO_EDGE_URL:-} ]] || die "an owner's build names its edge: set SYLO_EDGE_URL (wss://edge.${owner}.sylo.im/connect for the dev environment)"
      # Its backend too, or the host core can't renew its own edge tokens and its link depends on the page for every one (hands/mint.rs).
      [[ -n ${SYLO_API_URL:-} ]] || log "note: an owner's build is given its backend with SYLO_API_URL (https://api.${owner}.sylo.im for the dev environment); without it the page hands every edge token"
    fi
  fi
  if [[ -n ${ownerfeed} ]]; then
    [[ -n ${owner} && ${mode} == build ]] || die "--owner-feed is for an owner's build"
    [[ ${ownerfeed} =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/[A-Za-z0-9._~/-]*/desktop/latest\.json$ ]] || die "--owner-feed is an https address ending in /desktop/latest.json"
  fi
  if [[ -n ${channel} || (-n ${run} && -z ${owner}) || ${mode} == version || ${mode} == installers || ${mode} == notarize-dmg ]]; then
    [[ ${channel} == staging || ${channel} == production ]] || die "desktop ${mode} needs --channel staging or --channel production"
    [[ ${run} =~ ^[1-9][0-9]*$ ]] || die "desktop ${mode} needs --run <n>, the release run's number"
  fi
}

# The facts `py channel` prints for this channel (or none) and run on this system, into `facts`.
load_facts() {
  local printed key value
  printed="$(py channel tauri.conf.json Cargo.toml "${channel:-none}" "${run:--}" "$(desktop_system)" "${owner}")" || die "tauri.conf.json, an overlay or Cargo.toml can't name this build"
  while IFS='=' read -r key value; do
    facts["${key}"]="${value%$'\r'}"
  done <<<"${printed}"
}

# What the build in <dir> says it was built as must be what this run makes.
proof_build=0
built_as() {
  local dir="$1" mode="${2:-}" expected found
  expected="$(printf 'channel=%s\nidentifier=%s\nsemver=%s' "${channel:-none}" "${facts[identifier]}" "${facts[semver]}")"
  if [[ -n ${owner} ]]; then expected+="$(printf '\nowner=%s' "${owner}")"; fi
  found="$(cat -- "${dir}/${BUILT_AS}" 2>/dev/null)" || die "${ws}/${dir} says nothing of what it was built as: run tools/ci/rust.sh desktop build first"
  # A proof build (--dev-feed) says so, and only a bundle signed for a developer's own machine takes it: no DMG, archive, notarization or
  # release comes from it, and no Developer ID signs it.
  found="${found//$'\r'/}"
  if [[ ${found} == *$'\ndev_feed=1' ]]; then
    found="${found%$'\ndev_feed=1'}"
    proof_build=1
  fi
  [[ ${found} == "${expected}" ]] ||
    die "the app in ${ws}/${dir} was built as ${found//$'\n'/, }, not ${expected//$'\n'/, }: build it again with the same --channel and --run"
  [[ ${mode} == bundle || ${proof_build} == 0 ]] || die "the app in ${ws}/${dir} is a proof build (--dev-feed): only \`desktop bundle\` takes it, and only for a developer's own machine"
}

# `desktop version`: the channel's version strings, one name=value a line.
version_desktop() {
  py version Cargo.toml "${channel}" "${run}" || die "Cargo.toml's version can't make a ${channel} release"
}

# The crypto core the desktop app links is its release build: neither the core's test-only inputs nor the dispatcher's vector runner is on
# in any build of the app, for any target, as Cargo resolves the features (dev-dependencies left out, as no release build has them).
desktop_core_release() {
  local tree failed=0
  tree="$(cargo tree --frozen -e features,no-dev -i sylo-crypto-core -p sylo-desktop --target all --prefix none)" || return 1
  if grep -q 'feature "test-inputs"' <<<"${tree}"; then
    log "the desktop app builds the crypto core with test-inputs"
    failed=1
  fi
  tree="$(cargo tree --frozen -e features,no-dev -i sylo-crypto-wasm -p sylo-desktop --target all --prefix none)" || return 1
  if grep -q 'feature "vectors"' <<<"${tree}"; then
    log "the desktop app builds the crypto core's dispatcher with its vector runner"
    failed=1
  fi
  return "${failed}"
}

# A desktop test that holds a wall-clock bound (a file event told within 30 ms) has a name that starts `timed_`. Beside two thousand tests run in
# parallel a loaded runner misses such a bound, so the suite skips those names and `desktop_timed_tests` runs only them, one at a time.
readonly TIMED_TESTS=::timed_

# The sum of one count ("passed", "failed") over every `test result:` line a `cargo test` run printed into a file.
tests_counted() {
  local file="$1" what="$2" line sum=0
  while IFS= read -r line; do
    if [[ ${line} =~ ^test\ result:.*[^0-9]([0-9]+)\ ${what}\; ]]; then sum=$((sum + BASH_REMATCH[1])); fi
  done <"${file}"
  printf '%s\n' "${sum}"
}

# The failed tests' names in a `cargo test` run's output file, one a line, each once, from each test run's closing list (`failures:`, the names indented
# four spaces, `test result:`), not from the line each test ends with, inside which other tests' stderr lands. libtest writes `running N tests`,
# `failures:` and each listed name whole with their line's end; stray text can precede `test result:`. Fails, with the output's last lines, unless every
# binary cargo started began a run, each run ended in a result line whose failed count its list matches, and some list names a test.
tests_failed() {
  local file="$1" line binary="a test binary" waiting=0 open=0 listing=0 failed name why=""
  local -a listed=() names=()
  local -A seen=()
  # cargo's line before each test binary, and before a crate's doctests (which run once or twice: merged, then those that must run alone); not -v's
  # commands, which it prints in backquotes
  local started='^ +(Running [^`].*|Doc-tests [^ ]+)$' begins='^running [0-9]+ tests?(,.*)?$'
  while IFS= read -r line || [[ -n ${line} ]]; do
    line="${line%$'\r'}"
    if [[ ${line} =~ ${started} || ${line} =~ ${begins} ]] && ((open)); then
      why="${binary} stopped before its result line"
      break
    fi
    if [[ ${line} =~ ${started} ]]; then
      if ((waiting)); then
        why="${binary} began no tests"
        break
      fi
      binary="\`${line#"${line%%[! ]*}"}\`"
      waiting=1
    elif [[ ${line} =~ ${begins} ]]; then
      waiting=0
      open=1
      listing=0
      listed=()
    elif [[ ${line} == failures: ]]; then
      # a run's two lists both start so (each test's output, then the names alone): the last one before its result line is the one read
      listing=1
      listed=()
    elif [[ ${line} == *"test result: "* ]]; then
      failed=0
      if [[ ${line} =~ [^0-9]([0-9]+)\ failed\; ]]; then failed="${BASH_REMATCH[1]}"; fi
      if ((${#listed[@]} != failed)); then
        why="the closing list before \`${line}\` gives ${#listed[@]} name(s)"
        break
      fi
      for name in "${listed[@]}"; do
        if [[ -z ${seen[${name}]:-} ]]; then
          seen[${name}]=1
          names+=("${name}")
        fi
      done
      open=0
      listing=0
      listed=()
    elif ((listing)) && [[ ${line} =~ \ {4}([^[:space:]]+)$ ]]; then
      listed+=("${BASH_REMATCH[1]}")
    fi
  done <"${file}"
  if [[ -z ${why} ]]; then
    if ((open)); then
      why="${binary} stopped before its result line"
    elif ((waiting)); then
      why="${binary} began no tests"
    elif ((${#names[@]} == 0)); then
      why="no binary's closing list names a failed test"
    fi
  fi
  if [[ -n ${why} ]]; then
    log "the tests failed, but ${why}: none is run again. The output's last lines:"
    tail -n 30 -- "${file}" >&2
    return 1
  fi
  printf '%s\n' "${names[@]}"
}

# The desktop crates' timed tests alone, one at a time, with the `cargo test` command given: any failure fails, with no second run, and so does a
# run in which none ran (a filter that matches nothing passes), as a bound nobody measured holds nothing.
desktop_timed_tests() {
  local out status=0 ran
  out="$(mktemp)" || die "mktemp failed"
  "$@" -- --test-threads=1 "${TIMED_TESTS}" 2>&1 | tee "${out}" || status=$?
  ran="$(($(tests_counted "${out}" passed) + $(tests_counted "${out}" failed)))"
  rm -f -- "${out}"
  if ((status != 0)); then return 1; fi
  if ((ran == 0)); then
    log "no timed test ran: the tests named ${TIMED_TESTS#::}... are gone, or the filter no longer finds them"
    return 1
  fi
  log "timed tests that ran, one at a time: ${ran}"
}

# `desktop lint`: rustfmt, Clippy and the crates' unit tests (`--lib`) for the desktop app, for a pull request into dev (gate.yml's checks job;
# scripts/prepush.sh): the same checks, flags and profile as `desktop build`, without the crate gates' stamp or the app. The tests run in release,
# as every shipped build runs them: `cfg(debug_assertions)` changes values the code and its tests read (the host's word, `remote-dev` against
# `remote`), and a test that passes in debug broke every release build once. Tauri compiles the web
# build in apps/app/dist/web into the app, and Clippy only needs the folder to exist, so a checkout with no web build gets a one-file stub there,
# removed again when the run ends; a real web build is left alone. The crates' allowlist and release age run first, offline, because Clippy
# runs build scripts and `cargo fetch` downloads whatever Cargo.lock names.
# The desktop crates' unit tests in release. Many of them wait on real time (a program's grace, a socket) and a loaded runner can pass a wait: a test
# that failed is run again alone, once, and only one that fails twice fails the run. Prints each failure's name before the second run.
desktop_lib_tests() {
  local flags="$1" out names
  # A step started in the background (scripts/prepush.sh runs it so) starts with SIGINT ignored, which no child can catch again, and the host's tests
  # interrupt a program that traps it; the tests are started with the default handling back. Windows' own Python has no exec (its execvp starts the
  # program and exits 0 at once, whatever the tests answer), so there it runs the tests as a child and exits with their code.
  local -a fresh=(python3 -I -c 'import os, signal, subprocess, sys; signal.signal(signal.SIGINT, signal.SIG_DFL); sys.exit(subprocess.call(sys.argv[1:])) if os.name == "nt" else os.execvp(sys.argv[1], sys.argv[1:])')
  out="$(mktemp)" || die "mktemp failed"
  if env CARGO_ENCODED_RUSTFLAGS="${flags}" "${fresh[@]}" cargo test --frozen --release --lib --no-fail-fast -- --skip "${TIMED_TESTS}" 2>&1 |
    tee "${out}"; [[ ${PIPESTATUS[0]} -eq 0 ]]; then
    rm -f -- "${out}"
    return 0
  fi
  names="$(tests_failed "${out}")" || names=""
  rm -f -- "${out}"
  [[ -n ${names} ]] || return 1
  log "run again, alone: ${names//$'\n'/ }"
  # shellcheck disable=SC2086 # one name per word
  env CARGO_ENCODED_RUSTFLAGS="${flags}" "${fresh[@]}" cargo test --frozen --release --lib --no-fail-fast -- --exact ${names}
}

# The desktop build's crate tests (every target, the timed ones skipped), with the one second chance `desktop_lib_tests` gives a lint run: a test that failed
# is run again alone, once, and only one that fails twice fails the build. Many of them wait on real time or on a worker process, and a build on a busy
# machine (load 60+: a different test failed on each of five runs of one tip) trips a wait that has nothing to do with the code. Prints each failure's name first.
desktop_build_tests() {
  local out names
  out="$(mktemp)" || die "mktemp failed"
  if "$@" 2>&1 | tee "${out}"; [[ ${PIPESTATUS[0]} -eq 0 ]]; then
    rm -f -- "${out}"
    return 0
  fi
  names="$(tests_failed "${out}")" || names=""
  rm -f -- "${out}"
  [[ -n ${names} ]] || return 1
  log "run again, alone: ${names//$'\n'/ }"
  # shellcheck disable=SC2086 # one name per word
  # the command given ends in `-- --skip "${TIMED_TESTS}"`, which the second run replaces with the names
  "${@:1:$#-3}" -- --exact ${names}
}

desktop_lint() {
  local passed flags mingw
  command -v node >/dev/null || die "node not found: the crates' allowlist and release age run before anything is fetched"
  passed="$(node "${root}/tools/src/deps-check.ts" cargo "${ws}")" || die "the crates failed the allowlist or the release age. Nothing was fetched or compiled."
  [[ ${passed} == "deps:check: every crate in ${ws}/Cargo.lock is on "* ]] ||
    die "deps-check.ts exited 0 but didn't say the crates passed (printed: ${passed:-nothing}). Nothing was fetched or compiled."
  if [[ ! -f ${root}/${DESKTOP_WEB}/index.html ]]; then
    mkdir -p -- "${root}/${DESKTOP_WEB}" || die "cannot make ${DESKTOP_WEB} for the web build's stub"
    lint_stub="${root}/${DESKTOP_WEB}/index.html"
    printf '<!doctype html><title>lint stub</title>\n' >"${lint_stub}" || die "cannot write the web build's stub"
  fi
  flags="$(remap_flags)" || die "cannot set the build's path remapping"
  fetch_crates || die "cargo fetch failed"
  check "rustfmt" cargo fmt --all --check
  check "clippy" denied env CARGO_ENCODED_RUSTFLAGS="${flags}" cargo clippy --frozen --release --all-targets -- -D warnings
  # The host crate also ships on Windows; a unix-only import or API there, or a lint only its cfg arms raise (a needless `return` that ends a
  # cfg(not(unix)) block), fails the release's windows job after main, so it is linted here with the release's flags, on dev.
  # A check links nothing, so the target's standard library is all it needs; the pinned toolchain file lists no targets beyond wasm, so it is added here.
  rustup target add x86_64-pc-windows-msvc >/dev/null 2>&1 || die "cannot add the x86_64-pc-windows-msvc target for the host crate's Windows check"
  check "tests (release, as the shipped builds run them)" desktop_lib_tests "${flags}"
  check "timed tests, one at a time" desktop_timed_tests env CARGO_ENCODED_RUSTFLAGS="${flags}" cargo test --frozen --release --lib --no-fail-fast
  check "windows host-core" denied env CARGO_ENCODED_RUSTFLAGS="${flags}" cargo clippy --frozen --release --target x86_64-pc-windows-msvc -p sylo-host-core --all-targets -- -D warnings
  # The whole app's Windows code (the window, the tray, the browser's WebView2, the hands, the terminal) compiled nowhere before the release's windows
  # job after main: Clippy for x86_64-pc-windows-gnu here, with llvm-mingw's compiler and headers for the build scripts' C (ring) and resources
  # (tauri-winres), and no Microsoft SDK. A Windows checkout skips it (the release's job lints it natively); any other host without a pinned
  # llvm-mingw fails, rather than passing unchecked.
  if ! windows_host; then
    mingw="$(install_mingw)" || die "cannot set up llvm-mingw for the app's Windows check"
    rustup target add x86_64-pc-windows-gnu >/dev/null || die "cannot add the x86_64-pc-windows-gnu target for the app's Windows check"
    check "windows app" denied env PATH="${mingw}:${PATH}" CC_x86_64_pc_windows_gnu=x86_64-w64-mingw32-clang AR_x86_64_pc_windows_gnu=llvm-ar \
      CARGO_ENCODED_RUSTFLAGS="${flags}" cargo clippy --frozen --release --target x86_64-pc-windows-gnu --all-targets -- -D warnings
  else
    log "windows app: skipped on Windows, where the release's windows job lints it natively"
  fi
  stop_if_failed
  log "the desktop app's rustfmt, Clippy and release tests passed, and it lints clean for Windows"
}

# The desktop app's build, once the gates passed in the same place: rustfmt, the crypto core's features, Clippy and its tests, then the app
# for this machine, or for --target (Clippy for that target, the tests for this machine's, which a target of another system or architecture
# can't run), whose window shows the web build Tauri compiles in from apps/app/dist/web (tauri.conf.json's frontendDist), which
# `pnpm --filter @sylo/app build:web` makes first. A channel's build compiles in its identity and version (TAURI_CONFIG) and the channel its
# updates come from (SYLO_UPDATE_CHANNEL: the feed and key of src/updates/channel.rs; its tests refuse a channel with no key). Like the module,
# the app must hold no path of the machine that built it. The build says what it was built as in target/[<triple>/]release/sylo-desktop.built.
readonly DESKTOP_WEB=apps/app/dist/web
build_desktop() {
  local dir=target/release app flags host
  local -a on_target=() channel_env=() feature=()
  ((devfeed == 0)) || feature=(--features dev-feed)
  if [[ -n ${target} ]]; then
    dir="target/${target}/release"
    on_target=(--target "${target}")
  fi
  app="${dir}/sylo-desktop"
  case "$(uname -s)" in MINGW* | MSYS*) app+=.exe ;; esac
  stamp_matches || die "no desktop build without a pass of the crate gates on these inputs"
  [[ -f ${root}/${DESKTOP_WEB}/index.html ]] || die "no web build in ${DESKTOP_WEB}: run pnpm --filter @sylo/app build:web first"
  load_facts
  if [[ -n ${facts[tauri_config]} ]]; then channel_env=(TAURI_CONFIG="${facts[tauri_config]}"); fi
  if [[ -n ${channel} ]]; then channel_env+=(SYLO_UPDATE_CHANNEL="${channel}"); fi
  # The owner's dev app reads its updates from the feed it is built with (src/updates/channel.rs, `of_owner_build`), never from anywhere else.
  if [[ -n ${ownerfeed} ]]; then channel_env+=(SYLO_OWNER_UPDATE_FEED="${ownerfeed}"); fi
  host="$(rustc -vV | sed -n -e 's/^host: //p')" || die "rustc -vV failed"
  flags="$(remap_flags)" || die "cannot set the build's path remapping"
  rm -f -- "${dir}/${BUILT_AS}"
  # Every step below builds with the same flags and settings, so the tests and the app share their crates' builds.
  check "rustfmt" cargo fmt --all --check
  check "the crypto core as it ships: no test-only inputs, no vector runner" desktop_core_release
  check "clippy" denied env CARGO_ENCODED_RUSTFLAGS="${flags}" "${channel_env[@]}" cargo clippy --frozen --release --all-targets "${on_target[@]}" "${feature[@]}" -- -D warnings
  if [[ -z ${target} || ${target} == "${host//$'\r'/}" ]]; then
    check "tests" desktop_build_tests denied env CARGO_ENCODED_RUSTFLAGS="${flags}" "${channel_env[@]}" cargo test --frozen --release --no-fail-fast -- --skip "${TIMED_TESTS}"
    check "timed tests, one at a time" desktop_timed_tests \
      denied env CARGO_ENCODED_RUSTFLAGS="${flags}" "${channel_env[@]}" cargo test --frozen --release --no-fail-fast
  else
    log "the tests run in this machine's own build (${host//$'\r'/}), not ${target}'s"
  fi
  stop_if_failed ". The app wasn't built."
  denied env CARGO_ENCODED_RUSTFLAGS="${flags}" "${channel_env[@]}" cargo build --frozen --release -p sylo-desktop "${on_target[@]}" "${feature[@]}" ||
    die "the desktop app's build failed"
  module_paths "${app}" || die "the desktop app holds a path of this machine"
  # The proof feed's variable is in the app only when this build asked for it: a release must not carry a way to read another feed.
  if LC_ALL=C grep -q -a -F SYLO_DEV_UPDATE_FEED "${app}"; then
    ((devfeed)) || die "the desktop app holds the proof feed (dev-feed) without --dev-feed: it would let a person point its updates elsewhere"
  else
    ((devfeed == 0)) || die "--dev-feed built an app with no proof feed in it"
  fi
  if [[ -n ${ownerfeed} ]]; then
    LC_ALL=C grep -q -a -F "${ownerfeed}" "${app}" || die "the owner's dev app was built without the feed it was asked for"
  fi
  printf 'channel=%s\nidentifier=%s\nsemver=%s\n' "${channel:-none}" "${facts[identifier]}" "${facts[semver]}" >"${dir}/${BUILT_AS}" ||
    die "cannot write ${ws}/${dir}/${BUILT_AS}"
  if ((devfeed)); then printf 'dev_feed=1\n' >>"${dir}/${BUILT_AS}" || die "cannot write ${ws}/${dir}/${BUILT_AS}"; fi
  if [[ -n ${owner} ]]; then printf 'owner=%s\n' "${owner}" >>"${dir}/${BUILT_AS}" || die "cannot write ${ws}/${dir}/${BUILT_AS}"; fi
  log "the desktop app is in ${ws}/${app}, built as ${facts[name]} (${facts[identifier]}) ${facts[semver]}"
}

# `desktop bundle`, on macOS: that build as an app bundle, signed under the hardened runtime, once the gates passed in the same place: Sylo.app
# for a developer's build, <name>.app for a channel's (production's Sylo.app, staging's Sylo Staging.app beside it). With --universal, the
# arm64 and x86_64 builds (`desktop build --target aarch64-apple-darwin`, `--target x86_64-apple-darwin`) in one executable, checked to hold
# exactly both. Its Info.plist is macos/Info.plist with the build's identity and versions stamped in, its icon the channel's. macOS keeps the
# person's permissions (Accessibility, Screen Recording, control of other apps) for an app's identifier and its signature's designated
# requirement, which a bare executable lacks. Ad hoc (the default), that requirement matches the one build alone, so every build is asked
# again; signed with a developer's Apple Development identity (SYLO_MAC_SIGNING_IDENTITY) it names their certificate, so their grants carry
# over to their next build. A Developer ID identity signs what `desktop notarize` sends to Apple. A bundle that fails a check is removed.
readonly DESKTOP_BUNDLE=target/release/Sylo.app
# The bundle this run assembles, which a failed step removes.
bundled=""
# The two entitlements the app is signed with (Apple events, and audio input for a voice message); the checks refuse any other (the sandbox,
# JIT, disabled library validation, get-task-allow).
# The exceptions are a channel's Developer ID build and an owner's development build with its own profile (`keychain_channel`), which also carry the Keychain group that lets it keep Secure Enclave keys, with the
# provisioning profile that grants it (`keychain_channel`): a restricted entitlement without its profile kills an app at launch, so every
# other build (ad hoc, a developer's, CI's) claims none and carries no profile. Each channel has its own profile and its own entitlements
# (macos/Sylo.<channel>.entitlements), and a channel whose profile isn't committed has no Developer ID build: `desktop bundle` refuses it.
readonly DESKTOP_ENTITLEMENTS=(com.apple.security.automation.apple-events com.apple.security.device.audio-input)
readonly STAGING_PROFILE=macos/profiles/im.sylo.desktop.staging.provisionprofile
readonly PRODUCTION_PROFILE=macos/profiles/im.sylo.desktop.provisionprofile
# Whether a build of kind $1 (adhoc, development or developer-id) is one that carries the Keychain group.
# An owner's development build carries it too when SYLO_MAC_OWNER_PROFILE names the development provisioning profile of its identifier (a file kept
# on the owner's Mac, never in the repository: it names that Mac), so a Mac with a Secure Enclave keeps its device's keys there, not in files.
keychain_channel() { [[ (-n ${channel} && $1 == developer-id) || (-n ${owner} && -n ${SYLO_MAC_OWNER_PROFILE:-} && $1 == development) ]]; }
# The entitlements template of this build's Keychain group, and its name once stamped.
entitlements_template() { if [[ -n ${owner} ]]; then printf 'macos/Sylo.owner.entitlements\n'; else printf 'macos/Sylo.%s.entitlements\n' "${channel}"; fi; }
# The provisioning profile of this channel's Developer ID build.
channel_profile() {
  if [[ -n ${owner} ]]; then
    printf '%s\n' "${SYLO_MAC_OWNER_PROFILE}"
    return
  fi
  case ${channel} in
    staging) printf '%s\n' "${STAGING_PROFILE}" ;;
    production) printf '%s\n' "${PRODUCTION_PROFILE}" ;;
    *) return 1 ;;
  esac
}
# The architectures of a universal executable, as `lipo -archs` names them, sorted.
readonly UNIVERSAL_ARCHS="arm64 x86_64"
bundle_desktop() {
  local app icns kind=adhoc identity=- found timestamp=() triple entitlements_file profile="" stamped
  local -a plist_check=() profile_flag=()
  # An owner's profile names the Macs it provisions, which the profile checks are told.
  [[ -z ${owner} ]] || profile_flag=(development)
  [[ "$(uname -s)" == Darwin ]] || die "Sylo.app is macOS's: run tools/ci/rust.sh desktop bundle on a Mac"
  stamp_matches || die "no app bundle without a pass of the crate gates on these inputs"
  load_facts
  if ((universal)); then
    for triple in aarch64-apple-darwin x86_64-apple-darwin; do
      [[ -f target/${triple}/release/sylo-desktop ]] ||
        die "no ${triple} app in ${ws}/target/${triple}/release to bundle: run tools/ci/rust.sh desktop build --target ${triple} first"
      built_as "target/${triple}/release" bundle
    done
  else
    [[ -f target/release/sylo-desktop ]] || die "no app in ${ws}/target/release to bundle: run tools/ci/rust.sh desktop build first"
    built_as target/release bundle
  fi
  app="target/release/${facts[name]}.app"
  bundled="${app}"
  if [[ -n ${channel} ]]; then plist_check=("tauri.${channel}.json" "${facts[macos_short]}" "${facts[macos_build]}"); fi
  if [[ -n ${owner} ]]; then
    # An owner's build has no overlay file: its identity is the one the config gave Tauri, written here for the check.
    printf '{"identifier":"%s","productName":"%s"}\n' "${facts[identifier]}" "${facts[name]}" >"${tmpdir}/tauri.owner.json" ||
      die "cannot write the owner's identity for the Info.plist check"
    plist_check=("${tmpdir}/tauri.owner.json" "${facts[macos_short]}" "${facts[macos_build]}")
  fi
  if [[ -n ${SYLO_MAC_SIGNING_IDENTITY:-} ]]; then
    found="$(signing_identity "${SYLO_MAC_SIGNING_IDENTITY}")" ||
      die "no identity to sign Sylo.app with: SYLO_MAC_SIGNING_IDENTITY must name one \`security find-identity -v -p codesigning\` lists"
    read -r kind identity <<<"${found//$'\r'/}"
  fi
  [[ ${proof_build} == 0 || ${kind} != developer-id ]] || die "a proof build (--dev-feed) isn't signed with a Developer ID"
  # Apple notarizes a Developer ID signature only with a secure timestamp; a development one takes none, so a local build needs no network.
  case ${kind} in
    development) timestamp=(--timestamp=none) ;;
    developer-id) timestamp=(--timestamp) ;;
  esac
  plutil -lint macos/Info.plist macos/Sylo.entitlements macos/Sylo.staging.entitlements macos/Sylo.owner.entitlements macos/im.sylo.desktop.home.plist >&2 ||
    die "macos/Info.plist, macos/Sylo.entitlements, macos/Sylo.staging.entitlements, macos/Sylo.owner.entitlements or macos/im.sylo.desktop.home.plist isn't a well-formed property list"
  entitlements_file=macos/Sylo.entitlements
  if keychain_channel "${kind}"; then
    profile="$(channel_profile)" || die "no provisioning profile is named for the ${channel} channel"
    stamped="${tmpdir}/$(basename "$(entitlements_template)")"
    # Signed without its profile, the app would start, keep its keys in files and take no Sylo in, and nothing would say so.
    [[ -f ${profile} ]] || die "$(missing_profile "${profile}")"
    if [[ ${channel} != staging ]]; then
      plutil -lint "$(entitlements_template)" >&2 || die "$(entitlements_template) isn't a well-formed property list"
    fi
    # The profile (a Developer ID one, public in every app that ships it) must be this app's, grant the group and be unexpired before it is
    # embedded; the entitlements take their team from it.
    profile_plist "${profile}" "${tmpdir}/profile.plist" || die "${profile} isn't a signed provisioning profile"
    py stamp-entitlements "$(entitlements_template)" "${tmpdir}/profile.plist" "${facts[identifier]}" "${stamped}" ${profile_flag[@]+"${profile_flag[@]}"} ||
      die "${profile} can't sign ${facts[identifier]} with the Keychain group"
    entitlements_file="${stamped}"
  fi
  rm -rf -- "${app}"
  mkdir -p -- "${app}/Contents/MacOS" "${app}/Contents/Resources" || unbundle "cannot assemble ${ws}/${app}"
  if ((universal)); then
    lipo -create -output "${app}/Contents/MacOS/sylo-desktop" target/aarch64-apple-darwin/release/sylo-desktop \
      target/x86_64-apple-darwin/release/sylo-desktop || unbundle "lipo couldn't join the arm64 and x86_64 apps"
    found="$(lipo -archs "${app}/Contents/MacOS/sylo-desktop")" || unbundle "lipo can't read the executable it made"
    found="$(tr ' ' '\n' <<<"${found}" | sed -e '/^$/d' | sort | tr '\n' ' ')"
    [[ ${found% } == "${UNIVERSAL_ARCHS}" ]] || unbundle "the universal executable holds ${found% }, not ${UNIVERSAL_ARCHS}"
  else
    cp -- target/release/sylo-desktop "${app}/Contents/MacOS/" || unbundle "cannot assemble ${ws}/${app}"
  fi
  py info-stamp macos/Info.plist "${app}/Contents/Info.plist" "${facts[identifier]}" "${facts[name]}" "${facts[macos_short]}" "${facts[macos_build]}" ||
    unbundle "cannot stamp ${ws}/${app}'s Info.plist"
  # The background agent that runs your Sylo's runtime (src/home/register.rs), which SMAppService registers from here: the build's identifier
  # stamped in, sealed by the app's signature with the rest of the bundle.
  mkdir -p -- "${app}/Contents/Library/LaunchAgents" || unbundle "cannot assemble ${ws}/${app}"
  py home-agent-stamp macos/im.sylo.desktop.home.plist "${app}/Contents/Library/LaunchAgents/${facts[identifier]}.home.plist" "${facts[identifier]}" ||
    unbundle "cannot stamp ${ws}/${app}'s background agent"
  # Your Sylo's runtime for a Mac that hosts it (apps/home's build, `pnpm --filter @sylo/home build -- --out apps/home/dist/home --environment
  # <the channel's> --system darwin`, which a release's web job makes), when there is one: the agent runs it in place of its fixture, sealed by
  # the app's signature with the rest; an app without it takes no Sylo in (src/home/hosting.rs).
  if [[ -f ${root}/apps/home/dist/home/config.capnp ]]; then
    cp -R -- "${root}/apps/home/dist/home" "${app}/Contents/Resources/home" || unbundle "cannot copy the home's bundle into ${ws}/${app}"
    log "${facts[name]}.app carries the home's runtime bundle"
  fi
  # The Sylo extension for a Chrome that loads it from a folder (apps/extension's build for this channel's environment, `node apps/extension/build.mjs
  # --env <the channel's> --api <its backend> --wasm apps/app/dist/web/sylo_crypto.wasm --self-reload --out apps/extension/dist/app`), when this build
  # made one: the app keeps a copy current in its own data folder (src/hands/extension_folder.rs). The app installs it only if it carries a build file
  # (a `--self-reload` build): the worker reloads when that file changes, and one without it would be an extension that never updates.
  local extension_build="${root}/apps/extension/dist/app"
  if [[ -d ${extension_build} ]]; then
    cp -R -- "${extension_build}" "${app}/Contents/Resources/chrome-extension" || unbundle "cannot copy the extension's build into ${ws}/${app}"
    log "${facts[name]}.app carries the Chrome extension's build"
  fi
  # The icon is the channel's .icns beside its .png (tools/make-logo.py draws both): macOS's own grid, drawn at each size, not shrunk from one.
  icns="${facts[icon]%.png}.icns"
  cp -- "${icns}" "${app}/Contents/Resources/Sylo.icns" || unbundle "couldn't copy ${icns} to Sylo.icns"
  # The bundle holds one executable and no nested code, so one signature covers it. Nested code (a framework, helper or sidecar) would be
  # signed first, inside out, and never with --deep, which signs everything inside with the app's entitlements.
  # The profile goes in before the signature, which seals it with the rest of the bundle (it is the entitlements' proof to the system).
  if keychain_channel "${kind}"; then
    cp -- "${profile}" "${app}/Contents/embedded.provisionprofile" || unbundle "couldn't embed the provisioning profile in ${ws}/${app}"
  fi
  codesign --force --sign "${identity}" ${codesign_keychain[@]+"${codesign_keychain[@]}"} --options runtime "${timestamp[@]}" --entitlements "${entitlements_file}" "${app}" ||
    unbundle "codesign couldn't sign ${ws}/${app}"
  check "the signature, strictly" codesign --verify --strict --verbose=2 "${app}"
  check "$(signature_check "${kind}")" signature_kind "${app}" "${kind}"
  check "exactly the entitlements the app needs" signed_entitlements "${app}" "${kind}"
  check "the Info.plist: the build's identifier and name, the crate's executable, the build's versions, no URL types" \
    py info-plist "${app}/Contents/Info.plist" tauri.conf.json Cargo.toml "${plist_check[@]}"
  check "the background agent: the build's label, the app's own executable with --home, back only after an unclean exit" \
    py home-agent "${app}" "${facts[identifier]}"
  check "no path of this machine in the app" py app-paths "${app}" "${root}" "$(cargo_home)" "$(rustup_home)" "${HOME:-}"
  if ((${#failed[@]} > 0)); then rm -rf -- "${app}"; fi
  stop_if_failed ". ${ws}/${app} was removed."
  case ${kind} in
    adhoc) log "the app is in ${ws}/${app}, signed ad hoc" ;;
    development) log "the app is in ${ws}/${app}, signed with an Apple Development identity" ;;
    developer-id) log "the app is in ${ws}/${app}, signed with a Developer ID identity: tools/ci/rust.sh desktop notarize sends it to Apple" ;;
  esac
}

# Why a channel's Developer ID build stops when its profile $1 isn't in the checkout, and what the file is.
missing_profile() {
  printf '%s' "${ws}/$1 is missing, so the ${channel} channel has no Developer ID build: without it the app keeps no key in the Secure Enclave" \
    " and takes no Sylo in. It is the Developer ID provisioning profile Apple issues for the App ID ${facts[identifier]}, granting what the" \
    " staging channel's grants; commit it at that path (docs/ops/desktop-release.md, the Mac's provisioning profiles). Nothing was signed."
}

# A step of the bundle failed: what was assembled goes too, unsigned or unchecked as it is, so no app bundle is left to open.
unbundle() {
  rm -rf -- "${bundled:-${DESKTOP_BUNDLE}}"
  die "$*. ${ws}/${bundled:-${DESKTOP_BUNDLE}} was removed."
}

# The bundle `desktop bundle` made for this channel and run, after checking it is: its Info.plist names the build's identity and versions.
# Prints its path, and the architecture its installers' names carry: universal, aarch64 or x86_64.
channel_bundle() {
  local app="target/release/${facts[name]}.app" archs
  local -a plist_check=()
  if [[ -n ${channel} ]]; then plist_check=("tauri.${channel}.json" "${facts[macos_short]}" "${facts[macos_build]}"); fi
  [[ -f ${app}/Contents/Info.plist ]] || die "no ${ws}/${app}: run tools/ci/rust.sh desktop bundle first, with the same --channel and --run"
  py info-plist "${app}/Contents/Info.plist" tauri.conf.json Cargo.toml "${plist_check[@]}" >&2 ||
    die "${ws}/${app} isn't this build's: run tools/ci/rust.sh desktop bundle again, with the same --channel and --run"
  archs="$(lipo -archs "${app}/Contents/MacOS/sylo-desktop")" || die "lipo can't read ${ws}/${app}'s executable"
  archs="$(tr ' ' '\n' <<<"${archs}" | sed -e '/^$/d' | sort | tr '\n' ' ')"
  case ${archs% } in
    "${UNIVERSAL_ARCHS}") printf '%s\nuniversal\n' "${app}" ;;
    arm64) printf '%s\naarch64\n' "${app}" ;;
    x86_64) printf '%s\nx86_64\n' "${app}" ;;
    *) die "${ws}/${app}'s executable holds ${archs% }" ;;
  esac
}

# How many times `hdiutil create` is tried, and the pause between tries in seconds (SYLO_DMG_RETRY_PAUSE, 0 in tests).
DMG_TRIES=3
# `hdiutil create` of a DMG, tried up to DMG_TRIES times: on a CI runner it fails now and then for a moment's reason ("Resource busy" while a volume of
# the same name is still mounted, or Spotlight or XProtect holds the image). hdiutil's own words are kept, not silenced, and printed when a try fails;
# between tries a leftover mount of the volume is detached and the half-made image removed. Returns 1, the last try's words already printed.
make_dmg() {
  local volname="$1" source="$2" dmg="$3" try out="${tmpdir}/hdiutil-create.txt"
  for ((try = 1; try <= DMG_TRIES; try++)); do
    if hdiutil create -volname "${volname}" -srcfolder "${source}" -fs APFS -format ULFO "${dmg}" >"${out}" 2>&1; then return 0; fi
    log "hdiutil create failed (try ${try} of ${DMG_TRIES}):"
    sed 's/^/  /' "${out}" >&2
    rm -f -- "${dmg}"
    if [[ -d "/Volumes/${volname}" ]]; then
      log "a volume named ${volname} is still mounted: detaching it"
      detach "/Volumes/${volname}"
    fi
    if ((try < DMG_TRIES)); then sleep "${SYLO_DMG_RETRY_PAUSE:-5}"; fi
  done
  return 1
}

# `desktop dmg`, on macOS: the bundle in a DMG made by hdiutil alone (no Finder scripting, which is flaky on CI), holding the app and a link to
# /Applications to drag it onto, APFS and compressed (ULFO, which macOS 14 opens). It opens as an install window: 660 x 400 with no toolbar,
# the app's icon on the left, the link on the right and an arrow between them (macos/dmg/background.png, from background.svg). The window's
# settings are the volume's .DS_Store, which `rust_checks.py dmg-layout` writes into the folder the DMG is made from, beside the hidden folder
# of the picture. Then hdiutil's own check, and the DMG mounted read-only and listed: the app and the link in sight, those two hidden files
# behind, the window as written, the app's signature intact. Every mount is detached, also when a check fails; a DMG that fails one is
# removed. It carries the app as `desktop bundle` signed it (and `desktop notarize` stapled it); with a Developer ID identity in
# SYLO_MAC_SIGNING_IDENTITY the DMG itself is signed too, with a secure timestamp, for `desktop notarize-dmg` to send to Apple.
dmg_desktop() {
  local found app arch dmg stage="${tmpdir}/dmg" kind="" sha="" signed=0
  [[ "$(uname -s)" == Darwin ]] || die "a DMG is macOS's: run tools/ci/rust.sh desktop dmg on a Mac"
  load_facts
  found="$(channel_bundle)" || exit 1
  { read -r app && read -r arch; } <<<"${found}"
  dmg="${INSTALLERS}/${facts[file]}_${arch}.dmg"
  if [[ -n ${SYLO_MAC_SIGNING_IDENTITY:-} ]]; then
    found="$(signing_identity "${SYLO_MAC_SIGNING_IDENTITY}")" ||
      die "no identity to sign the DMG with: SYLO_MAC_SIGNING_IDENTITY must name one \`security find-identity -v -p codesigning\` lists"
    read -r kind sha <<<"${found//$'\r'/}"
  fi
  mkdir -p -- "${INSTALLERS}" "${stage}" || die "cannot make ${ws}/${INSTALLERS}"
  rm -f -- "${dmg}"
  ditto "${app}" "${stage}/${facts[name]}.app" || die "ditto couldn't copy ${ws}/${app}"
  ln -s /Applications "${stage}/Applications" || die "cannot make the link to /Applications"
  mkdir -p -- "${stage}/.background" || die "cannot make the DMG's hidden folder of the picture"
  cp -- macos/dmg/background.png "${stage}/.background/background.png" || die "cannot put ${ws}/macos/dmg/background.png in the DMG"
  py dmg-layout "${stage}" "${facts[name]}" "${facts[name]}" || die "the install window's layout isn't made"
  make_dmg "${facts[name]}" "${stage}" "${dmg}" || die "hdiutil couldn't make ${ws}/${dmg}, after ${DMG_TRIES} tries"
  # Only a Developer ID signs a DMG people download: a development identity's DMG would only be refused by Gatekeeper elsewhere.
  if [[ ${kind} == developer-id ]]; then
    codesign --force --sign "${sha}" ${codesign_keychain[@]+"${codesign_keychain[@]}"} --timestamp "${dmg}" || { rm -f -- "${dmg}"; die "codesign couldn't sign ${ws}/${dmg}"; }
    signed=1
  elif [[ -n ${kind} ]]; then
    log "the DMG isn't signed: only a Developer ID signs a DMG people download"
  fi
  check "hdiutil's own check of the DMG" hdiutil verify -quiet "${dmg}"
  mounted="${tmpdir}/mount"
  if hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "${mounted}" "${dmg}"; then
    check "the DMG holds the app, the link to /Applications and the install window's layout" py dmg "${mounted}" "${facts[name]}" "${facts[name]}"
    check "the app's signature, strictly, as the DMG holds it" codesign --verify --strict --verbose=2 "${mounted}/${facts[name]}.app"
    detach "${mounted}"
    mounted=""
  else
    mounted=""
    failed+=("the DMG mounts")
  fi
  if ((signed)); then check "the DMG's Developer ID signature, with a secure timestamp" dmg_signature "${dmg}"; fi
  if ((${#failed[@]} > 0)); then rm -f -- "${dmg}"; fi
  stop_if_failed ". ${ws}/${dmg} was removed."
  if ((signed)); then log "the DMG is ${ws}/${dmg}, signed with a Developer ID: tools/ci/rust.sh desktop notarize-dmg sends it to Apple"; else log "the DMG is ${ws}/${dmg}"; fi
}

# The DMG's own signature: valid, strictly, a Developer ID Application certificate's, its team named, with a secure timestamp.
dmg_signature() {
  local details
  codesign --verify --strict --verbose=2 "$1" >&2 || return 1
  if ! details="$(codesign --display --verbose=2 "$1" 2>&1)"; then
    log "${details}"
    return 1
  fi
  printf '%s\n' "${details}" >"${tmpdir}/dmg-signature.txt"
  py dmg-signature "${tmpdir}/dmg-signature.txt"
}

# Detaches a mounted DMG, by force if a first try fails (Spotlight or another reader may hold it a moment).
detach() {
  hdiutil detach -quiet "$1" || hdiutil detach -quiet -force "$1" || log "warning: couldn't detach $1"
}

# `desktop updater-tarball`, on macOS: the bundle as the updater's archive, <name>_<semver>_<arch>.app.tar.gz, made by macOS's own tar with
# COPYFILE_DISABLE and --no-mac-metadata, so it holds no AppleDouble (._) file, whose extraction into the bundle would break its seal, and
# --no-xattrs, as COPYFILE_DISABLE alone still keeps each file's extended attributes (com.apple.provenance) in pax headers; checked to hold
# the bundle alone, with no extended attribute and its executable still executable. D3 signs it for the feed (minisign).
updater_tarball_desktop() {
  local found app arch out
  local -a flavour
  [[ "$(uname -s)" == Darwin ]] || die "the updater's .app.tar.gz is macOS's: run tools/ci/rust.sh desktop updater-tarball on a Mac"
  load_facts
  found="$(channel_bundle)" || exit 1
  { read -r app && read -r arch; } <<<"${found}"
  out="${INSTALLERS}/${facts[file]}_${arch}.app.tar.gz"
  mkdir -p -- "${INSTALLERS}" || die "cannot make ${ws}/${INSTALLERS}"
  rm -f -- "${out}"
  # macOS's tar is bsdtar; GNU tar, which a Linux machine running this script's tests has, knows no --no-mac-metadata (nor AppleDouble).
  flavour=(--no-xattrs)
  if /usr/bin/tar --version 2>/dev/null | grep -q bsdtar; then flavour+=(--no-mac-metadata); fi
  COPYFILE_DISABLE=1 /usr/bin/tar "${flavour[@]}" -czf "${out}" -C target/release "${app##*/}" || { rm -f -- "${out}"; die "tar couldn't archive ${ws}/${app}"; }
  check "the archive holds the bundle alone, with no AppleDouble file or extended attribute" py tarball "${out}" "${facts[name]}"
  if ((${#failed[@]} > 0)); then rm -f -- "${out}"; fi
  stop_if_failed ". ${ws}/${out} was removed."
  log "the updater's archive is ${ws}/${out}"
}

# `desktop home-component [--from <folder>]`: your Sylo's runtime component for this system (src/home/pin.rs; docs/ops/desktop-release.md,
# "The runtime component") as a home downloads it, in target/home-component/out/: a Mac's or Windows', and Linux has none.
readonly HOME_COMPONENT=target/home-component
home_component_desktop() {
  case "$(desktop_system)" in
    macos) home_component_mac ;;
    windows) home_component_windows ;;
    *) die "the runtime component is the Mac's and Windows': run tools/ci/rust.sh desktop home-component on one of those" ;;
  esac
}

# On a Mac: each Mac's workerd, taken from Cloudflare's package as the lockfile pins it and by its integrity alone (tools/src/home-component.ts
# fetch --system darwin; --from names a folder that wrote already), each signed as
# im.sylo.workerd under the hardened runtime with exactly its architecture's entitlements, macos/workerd-<arm64|x64>.entitlements' (JIT, and
# on Intel unsigned executable memory, which V8 there needs), and checked; then both
# notarized, and each gzipped once its code is the one pinned (home-component.ts pack). They are signed with the identity
# SYLO_MAC_SIGNING_IDENTITY names: a Developer ID's with a secure timestamp, and then notarized with the notary key `desktop notarize`
# takes, which it needs. Without an identity, ad hoc and not notarized: a dry run, which says so, of a component every home refuses. A bare
# program takes no stapled ticket; Gatekeeper finds its notarization online. Any check that fails leaves no pack behind.
# The entitlements each Mac's component is signed with (component.rs, `entitlements`); the checks refuse any other set, as the agent does.
readonly HOME_COMPONENT_ENTITLEMENTS_ARM64=(com.apple.security.cs.allow-jit)
readonly HOME_COMPONENT_ENTITLEMENTS_X64=(com.apple.security.cs.allow-jit com.apple.security.cs.allow-unsigned-executable-memory)
readonly HOME_COMPONENT_IDENTIFIER=im.sylo.workerd
home_component_mac() {
  local programs="${tmpdir}/home-programs" out="${HOME_COMPONENT}/out" kind=adhoc identity=- found arch program details team zip
  local -a timestamp=() generator=(node "${root}/tools/src/home-component.ts")
  plutil -lint macos/workerd-arm64.entitlements macos/workerd-x64.entitlements >&2 ||
    die "macos/workerd-arm64.entitlements or macos/workerd-x64.entitlements isn't a well-formed property list"
  rm -rf -- "${out}"
  if [[ -n ${from} ]]; then
    [[ -d ${from} ]] || die "no folder of programs at ${from}: tools/src/home-component.ts fetch --out <folder> writes one"
    mkdir -p -- "${programs}" && cp -- "${from}/workerd-darwin-arm64" "${from}/workerd-darwin-x64" "${programs}/" ||
      die "${from} doesn't hold both programs, workerd-darwin-arm64 and workerd-darwin-x64"
  else
    "${generator[@]}" fetch --system darwin --out "${programs}" || die "Cloudflare's programs couldn't be taken from their packages as the lockfile pins them"
  fi
  if [[ -n ${SYLO_MAC_SIGNING_IDENTITY:-} ]]; then
    found="$(signing_identity "${SYLO_MAC_SIGNING_IDENTITY}")" ||
      die "no identity to sign the runtime with: SYLO_MAC_SIGNING_IDENTITY must name one \`security find-identity -v -p codesigning\` lists"
    read -r kind identity <<<"${found//$'\r'/}"
  fi
  case ${kind} in
    adhoc) dry_run_notice "the runtime component is signed ad hoc and not notarized, as no Developer ID signs it here: a home refuses it" ;;
    development) timestamp=(--timestamp=none) ;;
    developer-id)
      timestamp=(--timestamp)
      need_notary_key
      ;;
  esac
  for arch in arm64 x64; do
    program="${programs}/workerd-darwin-${arch}"
    found="$(lipo -archs "${program}")" || die "lipo can't read workerd-darwin-${arch}"
    [[ ${found} == "$([[ ${arch} == arm64 ]] && echo arm64 || echo x86_64)" ]] || die "workerd-darwin-${arch} holds ${found}, not that Mac's code alone"
    codesign --force --sign "${identity}" ${codesign_keychain[@]+"${codesign_keychain[@]}"} --options runtime "${timestamp[@]}" --identifier "${HOME_COMPONENT_IDENTIFIER}" \
      --entitlements "macos/workerd-${arch}.entitlements" "${program}" || die "codesign couldn't sign workerd-darwin-${arch}"
    check "workerd-darwin-${arch}'s signature, strictly" codesign --verify --strict --verbose=2 "${program}"
    check "workerd-darwin-${arch}: $(signature_check "${kind}")" signature_kind "${program}" "${kind}"
    check "workerd-darwin-${arch}: signed as ${HOME_COMPONENT_IDENTIFIER}" component_identifier "${program}"
    check "workerd-darwin-${arch}: exactly the entitlements the runtime needs on that Mac" component_entitlements "${program}" "${arch}"
    if [[ ${kind} != adhoc ]]; then
      details="$(codesign --display --verbose=2 "${program}" 2>&1)" || die "codesign can't describe workerd-darwin-${arch}"
      team="$(sed -n 's/^TeamIdentifier=//p' <<<"${details}")"
      check "workerd-darwin-${arch}: the requirement the agent checks, this team's and the runtime's identifier" codesign --verify --strict \
        "-R=anchor apple generic and certificate leaf[subject.OU] = \"${team}\" and identifier \"${HOME_COMPONENT_IDENTIFIER}\"" "${program}"
    fi
  done
  stop_if_failed ". Nothing was packed."
  if [[ ${kind} == developer-id ]]; then
    notary_key
    zip="${tmpdir}/home-component.zip"
    ditto -c -k --norsrc --noextattr --noacl "${programs}" "${zip}" || die "ditto couldn't zip the runtime for the notary service"
    notary_submit "${zip}" "the runtime component" || die "Apple didn't notarize the runtime component. Nothing was packed."
    log "the runtime component is notarized; a bare program takes no stapled ticket, so Gatekeeper finds it online"
  fi
  "${generator[@]}" pack --system darwin --from "${programs}" --out "${out}" ||
    { rm -rf -- "${out}"; die "the runtime component isn't the one src/home/pin.rs pins. Nothing was packed."; }
  case ${kind} in
    adhoc) log "the runtime component is in ${ws}/${out}, signed ad hoc: a dry run" ;;
    development) log "the runtime component is in ${ws}/${out}, signed with an Apple Development identity, for this Mac's own tests" ;;
    developer-id) log "the runtime component is in ${ws}/${out}, signed with a Developer ID and notarized" ;;
  esac
}

# On Windows: its workerd, workerd-windows-x64.exe, taken from Cloudflare's package as the lockfile pins it (fetch --system windows, or --from)
# and read as the program whose code the pin's digest is of; then, when SYLO_WIN_SIGN_CONFIG names the sign command tools/ci/win-sign.sh set
# up, signed with Authenticode by that script and its signature checked against WIN_PUBLISHER (`win-sign.sh verify`); without it, unsigned,
# as the app and its setup go, which says so. Then checked against the pin (the digest is the same signed or not) and gzipped. Any check that
# fails leaves no pack behind.
home_component_windows() {
  local programs="${tmpdir}/home-programs" out="${HOME_COMPONENT}/out" program
  local -a generator=(node "$(native_path "${root}/tools/src/home-component.ts")") sign=(bash "${root}/tools/ci/win-sign.sh")
  rm -rf -- "${out}"
  if [[ -n ${from} ]]; then
    [[ -d ${from} ]] || die "no folder of programs at ${from}: tools/src/home-component.ts fetch --system windows --out <folder> writes one"
    mkdir -p -- "${programs}" && cp -- "${from}/workerd-windows-x64.exe" "${programs}/" || die "${from} doesn't hold Windows' program, workerd-windows-x64.exe"
  else
    "${generator[@]}" fetch --system windows --out "$(native_path "${programs}")" ||
      die "Cloudflare's program couldn't be taken from its package as the lockfile pins it"
  fi
  program="${programs}/workerd-windows-x64.exe"
  check "workerd-windows-x64.exe: an x64 program whose code the pin's digest reads" home_component_digest "${generator[@]}" "${program}"
  stop_if_failed ". Nothing was signed or packed."
  if [[ -n ${SYLO_WIN_SIGN_CONFIG:-} ]]; then
    py sign-config "${SYLO_WIN_SIGN_CONFIG}" || die "SYLO_WIN_SIGN_CONFIG isn't the sign command tools/ci/win-sign.sh writes"
    "${sign[@]}" sign "$(native_path "${program}")" || die "tools/ci/win-sign.sh couldn't sign workerd-windows-x64.exe. Nothing was packed."
    check "workerd-windows-x64.exe: signed by WIN_PUBLISHER, timestamped and valid" "${sign[@]}" verify "${program}"
    check "workerd-windows-x64.exe: signed, an x64 program whose code the pin's digest still reads" home_component_digest "${generator[@]}" "${program}"
  else
    dry_run_notice "Windows' runtime component goes unsigned without SYLO_WIN_SIGN_CONFIG (WIN_SIGNING), as the app and its setup do"
  fi
  stop_if_failed ". Nothing was packed."
  "${generator[@]}" pack --system windows --from "$(native_path "${programs}")" --out "$(native_path "${out}")" ||
    { rm -rf -- "${out}"; die "the runtime component isn't the one src/home/pin.rs pins. Nothing was packed."; }
  if [[ -n ${SYLO_WIN_SIGN_CONFIG:-} ]]; then
    log "the runtime component is in ${ws}/${out}, signed with Authenticode"
  else
    log "the runtime component is in ${ws}/${out}, unsigned"
  fi
}

# The code digest home-component.ts reads of <program>, the generator's command before it: there is one, which goes to the log.
home_component_digest() {
  local found
  found="$("${@:1:$#-1}" digest "$(native_path "${!#}")")" || return 1
  log "its code's digest: ${found}"
}

# The identifier the component's signature carries, which must be the runtime's.
component_identifier() {
  local details
  details="$(codesign --display --verbose=2 "$1" 2>&1)" || { log "${details}"; return 1; }
  grep -qx "Identifier=${HOME_COMPONENT_IDENTIFIER}" <<<"${details}" || { log "${details}"; return 1; }
}

# The entitlements as codesign reads them from the component's signature for an architecture, which must be that one's alone.
component_entitlements() {
  local -a wanted=("${HOME_COMPONENT_ENTITLEMENTS_ARM64[@]}")
  [[ $2 != x64 ]] || wanted=("${HOME_COMPONENT_ENTITLEMENTS_X64[@]}")
  if ! codesign --display --entitlements - --xml "$1" >"${tmpdir}/component-entitlements.plist" 2>"${tmpdir}/component-entitlements.log"; then
    cat -- "${tmpdir}/component-entitlements.log" >&2
    return 1
  fi
  py entitlements "${tmpdir}/component-entitlements.plist" "${wanted[@]}"
}

# A dry run's notice: in a workflow's log as one, and on stderr anywhere else.
dry_run_notice() {
  if [[ ${GITHUB_ACTIONS:-} == true ]]; then printf '::notice::dry run: %s\n' "$*" >&2; else log "dry run: $*"; fi
}

# The tools `tauri bundle` would download, which `desktop installers` puts in its tools folder first, each checked against its SHA-256, so
# the bundler runs with the network closed: system|name|version|url|sha256|place in the tools folder[|the zip's folder to unpack there]. The
# places and the bundler's own checks (NSIS.exe's and the plugin's SHA-1s) are those of the Tauri CLI pnpm-workspace.yaml pins (2.12.3, its
# bundler 2.10.3): a bump checks them against its source, and CI's offline run proves them. GitHub publishes each release file's SHA-256;
# Microsoft's bootstrapper is pinned at the address its download link (go.microsoft.com/fwlink/p/?LinkId=2124703) led to on 2026-10-23.
readonly DESKTOP_BUNDLE_TOOLS=(
  "windows|NSIS|3.13|https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.13/nsis-3.13.zip|ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8|NSIS|nsis-3.13"
  "windows|nsis_tauri_utils|0.5.3|https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v0.5.3/nsis_tauri_utils.dll|5ba143b5db4a87d32d6e7802e033330aae56cbceabe0d1e3ba41948385ad4709|NSIS/Plugins/x86-unicode/additional/nsis_tauri_utils.dll"
  "windows|WebView2 bootstrapper|ed55121c-0243-4978-b7e7-56505b5b96ff|https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/ed55121c-0243-4978-b7e7-56505b5b96ff/MicrosoftEdgeWebview2Setup.exe|f414de01c4680f0bb0694d1ea7803c6968f3a81bf6bad01b89bfc65dce14c2a2|MicrosoftEdgeWebview2Setup.exe"
  "linux|AppRun|apprun-old|https://github.com/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-x86_64|f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f|AppRun-x86_64"
  "linux|linuxdeploy|07333c6|https://github.com/tauri-apps/binary-releases/releases/download/linuxdeploy-07333c6/linuxdeploy-x86_64.AppImage|36a2d7e274d12e1050d0e9ecfe11d339ed54720b2bec464c286d53f8b07f5c62|linuxdeploy-07333c6-x86_64.AppImage"
  "linux|AppImage runtime|20251108|https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64|2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d|runtime-x86_64"
)
# The bundler reaches the network through these, every spelling, pointed at a port where nothing listens: the bundler's HTTP client and
# curl both honour them, and nothing (NO_PROXY, a GitHub mirror) may route around them.
readonly CLOSED_PROXY=http://127.0.0.1:9
readonly OFFLINE=(HTTPS_PROXY="${CLOSED_PROXY}" https_proxy="${CLOSED_PROXY}" HTTP_PROXY="${CLOSED_PROXY}" http_proxy="${CLOSED_PROXY}"
  ALL_PROXY="${CLOSED_PROXY}" all_proxy="${CLOSED_PROXY}")
readonly ROUTES_AROUND=(NO_PROXY no_proxy TAURI_BUNDLER_TOOLS_GITHUB_MIRROR TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE)
# The pinned Tauri CLI (apps/desktop's one dev dependency), run by Node itself, with no package manager's shim between.
readonly DESKTOP_CLI=apps/desktop/node_modules/@tauri-apps/cli/tauri.js

# Puts the system's pinned tools in the bundler's tools folder <tools>, each downloaded, checked against its SHA-256, then placed (a zip's
# folder unpacked): what is there already is replaced, so nothing unchecked stays. Linux's are made executable, as the bundler runs them.
seed_tools() {
  local system="$1" tools="$2" plan name version url sha place folder download
  plan="$(py tools "${system}" "${DESKTOP_BUNDLE_TOOLS[@]}")" || die "the bundler's tools for ${system} aren't all pinned by URL and SHA-256"
  mkdir -p -- "${tools}" || die "cannot make the bundler's tools folder ${tools}"
  while IFS=$'\t' read -r name version url sha place folder; do
    folder="${folder%$'\r'}"
    download="${tmpdir}/tool-download"
    log "the bundler's ${name} ${version}, from ${url}"
    curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 8 --retry-all-errors "${CURL_BOUNDS[@]}" --output "${download}" -- "${url}" ||
      die "download failed: ${name} ${version}"
    printf '%s  %s\n' "${sha}" "${download}" | sha256sum --check --strict --status || die "checksum mismatch: ${name} ${version} from ${url}"
    rm -rf -- "${tools:?}/${place}"
    mkdir -p -- "$(dirname -- "${tools}/${place}")" || die "cannot make the folder for ${place}"
    if [[ -n ${folder} ]]; then
      py extract-zip "$(native_path "${download}")" "$(native_path "${tools}/${place}")" "${folder}" || die "cannot unpack ${name} ${version}"
    else
      mv -- "${download}" "${tools}/${place}" || die "cannot place ${name} ${version}"
      if [[ ${system} == linux ]]; then chmod +x -- "${tools}/${place}"; fi
    fi
  done <<<"${plan//$'\r'/}"
}

# The bundler can't reach the network: curl, which honours the same proxy settings as its HTTP client, fails to fetch each pinned tool's
# address with the bundler's environment.
offline_holds() {
  local url failed=0
  for url in $(printf '%s\n' "${DESKTOP_BUNDLE_TOOLS[@]}" | cut -d '|' -f 4); do
    if env "${ROUTES_AROUND[@]/#/-u}" "${OFFLINE[@]}" curl --silent --max-time 20 --output /dev/null -- "${url}"; then
      log "${url} was reachable with the bundler's environment"
      failed=1
    fi
  done
  return "${failed}"
}

# Each of the commands is on the PATH.
have_commands() {
  local command missing=0
  for command in "$@"; do
    command -v -- "${command}" >/dev/null 2>&1 || { log "${command} isn't installed"; missing=1; }
  done
  return "${missing}"
}

# Fills the associative array named <into> (the caller's) with both files of every diversion `dpkg-divert --list` prints, "[local ]diversion of
# <file> to <file>[ by <package>]": the original and where it went. A local diversion has no "by" part. The list is read in the C locale (the words are
# translated otherwise). A failing `dpkg-divert` is an error, never an empty list, and so is a line of neither form (a path with a space in it, say):
# a diversion this can't read is one it can't rule out.
divert_names() {
  local -n names="$1"
  local divert_list line
  divert_list=$(LC_ALL=C dpkg-divert --list) || { log "dpkg-divert --list failed"; return 1; }
  while IFS= read -r line; do
    [[ -n ${line} ]] || continue
    if [[ ${line} =~ ^(local\ )?diversion\ of\ ([^\ ]+)\ to\ ([^\ ]+)(\ by\ [^\ ]+)?$ ]]; then
      names["${BASH_REMATCH[2]}"]=1
      names["${BASH_REMATCH[3]}"]=1
    else
      log "dpkg-divert --list printed a line this can't read: ${line:0:200}"
      return 1
    fi
  done <<<"${divert_list}"
}

# The GStreamer files the AppImage carries, of Ubuntu's libgstreamer1.0-0 (the core elements and the plugin scanner), gstreamer1.0-plugins-base and
# -good and the AAC decoder of -bad (libgstfaad.so alone; the phone records voice messages as AAC in m4a, which WebKit plays only with a decoder, and
# linuxdeploy copies its library libfaad2 itself; the avatar's clips are WebM, VP9 in -good's libgstvpx.so and libgstmatroska.so, as there is no H.264 decoder here), which the system's WebKitGTK plays media with: the plugin files (libgst*.so) copied into the folder <plugins>, the scanner (gst-plugin-scanner)
# into the folder <helpers>. A file of any other package the machine has (another plugin, the PTP helper) is left out, so the AppImage doesn't depend on
# what else is installed, and the bundler's script, which copies a whole folder, holds nothing else. Each file is the package's own: one that
# `dpkg --verify` reports changed or missing, that a diversion (`dpkg-divert --list`) names on either side, or that is a link is refused, as is a
# path that isn't exactly /usr/lib/<architecture folder>/gstreamer-1.0/libgst<name>.so (or the scanner's), so a glob can't reach across folders.
# The optional third argument is a folder the system's files are read from instead of / (the tests'); the paths dpkg names stay the system's.
stage_gstreamer() {
  local plugins="$1" helpers="$2" system_root="${3:-}" package file count=0 scanners=0 line verified
  local -A changed=() diverted=()
  mkdir -p -- "${plugins}" "${helpers}" || return 1
  divert_names diverted || return 1
  for package in libgstreamer1.0-0 gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad; do
    dpkg -L "${package}:amd64" >"${tmpdir}/${package}.files" 2>/dev/null || { log "${package} isn't installed"; return 1; }
    # It checks only that each file exists, is a regular file where the package has a checksum, and that its MD5 is the package's (not size or mode),
    # and lists on stdout each one that fails, the path in its last field. It exits 0 whether or not it listed any, so anything else (1: the package
    # isn't installed, 2: it couldn't check) is a failure to check, and so is a line with no path to read.
    verified=0
    LC_ALL=C dpkg --verify "${package}:amd64" >"${tmpdir}/${package}.verify" 2>&1 || verified=$?
    ((verified == 0)) || { log "dpkg --verify couldn't check ${package} (status ${verified}): $(head -c 300 "${tmpdir}/${package}.verify")"; return 1; }
    while IFS= read -r line; do
      [[ -n ${line##* } ]] || { log "dpkg --verify printed a line with no path to read for ${package}: '${line:0:200}'"; return 1; }
      changed["${line##* }"]=1
    done <"${tmpdir}/${package}.verify"
    while IFS= read -r file; do
      if [[ ${package} == gstreamer1.0-plugins-bad && ! ${file} =~ ^/usr/lib/[a-z0-9_-]+/gstreamer-1\.0/libgstfaad\.so$ ]]; then
        continue # the rest of plugins-bad stays out
      elif [[ ${file} =~ ^/usr/lib/[a-z0-9_-]+/gstreamer-1\.0/libgst[^/]*\.so$ ]]; then
        stage_file "${file}" "${plugins}/" "${system_root}" || return 1
        count=$((count + 1))
      elif [[ ${file} =~ ^/usr/lib/[a-z0-9_-]+/gstreamer1\.0/gstreamer-1\.0/gst-plugin-scanner$ ]]; then
        stage_file "${file}" "${helpers}/" "${system_root}" || return 1
        scanners=$((scanners + 1))
      fi
    done <"${tmpdir}/${package}.files"
  done
  [[ -f ${plugins}/libgstfaad.so ]] || { log "gstreamer1.0-plugins-bad holds no libgstfaad.so (the AAC decoder)"; return 1; }
  # The avatar's clips: the web view has no H.264 decoder here, so it plays their WebM (VP9) twins (apps/app/src/presence/media/WebClip.web.tsx).
  [[ -f ${plugins}/libgstvpx.so && -f ${plugins}/libgstmatroska.so ]] || { log "gstreamer1.0-plugins-good holds no libgstvpx.so and libgstmatroska.so (the VP9 decoder and WebM demuxer the avatar plays through)"; return 1; }
  ((count >= 80)) || { log "only ${count} plugins found in libgstreamer1.0-0, gstreamer1.0-plugins-base, -good and -bad (Ubuntu's have over 100)"; return 1; }
  ((scanners == 1)) || { log "${scanners} gst-plugin-scanner found in libgstreamer1.0-0, not one"; return 1; }
  log "${count} GStreamer plugins and the plugin scanner staged"
}

# One file of a package for stage_gstreamer, copied into the folder <into> if it is the package's own: a regular file, no link, that `dpkg --verify`
# didn't report (changed[]) and no diversion names (diverted[]); those two arrays are the caller's. <system_root> is where the file is read from.
stage_file() {
  local file="$1" into="$2" system_root="${3:-}"
  [[ -f ${system_root}${file} && ! -L ${system_root}${file} ]] || { log "${file} is not a regular file of its package"; return 1; }
  [[ -z ${changed[${file}]:-} ]] || { log "${file} differs from the package that ships it (dpkg --verify)"; return 1; }
  [[ -z ${diverted[${file}]:-} ]] || { log "${file} is diverted (dpkg-divert --list)"; return 1; }
  cp -- "${system_root}${file}" "${into}"
}

# The pinned Tauri CLI's bundler for <bundles> (comma separated) with the config file <config>, with the network closed to it (OFFLINE) and the
# run's own settings, the rest of the arguments (NAME=value). On Windows it keeps the caller's environment, less what would route around the closed
# proxy. On Linux it runs linuxdeploy, its plugins, patchelf and file, which read many variables of their own (LD_LIBRARY_PATH and LD_PRELOAD load
# libraries into every program, and LINUXDEPLOY_*, LDAI_*, GSTREAMER_*, DEBUG, OUTPUT, UPDATE_INFORMATION, UPD_INFO, SIGN, SIGN_KEY, VERSION, ARCH,
# PKG_CONFIG*... decide what goes into the image), so it gets an empty environment with only these: PATH to find its tools, HOME, TMPDIR for scratch
# files, LC_ALL=C for tools whose words change by locale, and CARGO_HOME and RUSTUP_HOME when set. Anything else it needs is named here with the reason.
sign_config=""
home_config=""
run_bundler() {
  local system="$1" bundles="$2" config="$3"
  shift 3
  local -a command=(node "$(native_path "${root}/${DESKTOP_CLI}")" bundle --bundles "${bundles}" --config "$(native_path "${config}")")
  # Windows' sign command, when installers_desktop took one, and the home's bundle as resources: more configs, each merged over the last.
  if [[ -n ${sign_config} ]]; then command+=(--config "$(native_path "${sign_config}")"); fi
  if [[ -n ${home_config} ]]; then command+=(--config "$(native_path "${home_config}")"); fi
  command+=(--ci --verbose)
  if [[ ${system} == windows ]]; then
    env "${ROUTES_AROUND[@]/#/-u}" "${OFFLINE[@]}" "$@" "${command[@]}"
  else
    # CARGO_HOME and RUSTUP_HOME, when set, say where the Rust toolchain is (the Tauri CLI may call cargo); a machine that keeps it elsewhere than the
    # default would otherwise fail the bundle.
    local -a toolchain=()
    [[ -z ${CARGO_HOME:-} ]] || toolchain+=(CARGO_HOME="${CARGO_HOME}")
    [[ -z ${RUSTUP_HOME:-} ]] || toolchain+=(RUSTUP_HOME="${RUSTUP_HOME}")
    env -i PATH="${PATH}" HOME="${HOME:?}" TMPDIR="${TMPDIR:-/tmp}" LC_ALL=C ${toolchain[@]+"${toolchain[@]}"} "${OFFLINE[@]}" "$@" "${command[@]}"
  fi
}

# `desktop installers`, on Windows and Linux: the channel's installers from the app `desktop build` made for the same channel and run, by the
# pinned Tauri CLI's bundler (`tauri bundle`, which builds nothing) with tauri.conf.json's bundle settings and the channel's overlay and
# version: on Windows the per-user NSIS setup, on Linux the AppImage and the .deb. Its tools are seeded first, then it runs with the network
# closed to it, then nothing it changed may be a file the gates read. Then each installer is checked: the setup's script and manifest (per
# user, no administrator, our hooks and words); the .deb remade with its channel's version, its exact dependencies and its menu entry named
# after the identifier, then its fields and exactly its files; the AppImage's static runtime and what it unpacks to. None may hold a path of
# this machine. What passes is copied to target/installers/; macOS's installer is `desktop dmg`.
installers_desktop() {
  local system tools exe="" config bundles dir=target/release
  local -a settings=()
  sign_config=""
  home_config=""
  system="$(desktop_system)"
  [[ ${system} != macos ]] || die "macOS's installer is the DMG: run tools/ci/rust.sh desktop bundle, then desktop dmg"
  stamp_matches || die "no installers without a pass of the crate gates on these inputs"
  load_facts
  if [[ ${system} == windows ]]; then exe=.exe; fi
  [[ -f ${dir}/sylo-desktop${exe} ]] || die "no app in ${ws}/${dir} to bundle: run tools/ci/rust.sh desktop build first, with the same --channel and --run"
  built_as "${dir}"
  # Windows' signing (tools/ci/win-sign.sh setup writes it): one more config for the bundler, bundle.windows.signCommand alone, so Tauri signs
  # the app, its uninstaller and the setup. Without it they go unsigned, as every build but a release's does.
  if [[ -n ${SYLO_WIN_SIGN_CONFIG:-} ]]; then
    [[ ${system} == windows ]] || die "SYLO_WIN_SIGN_CONFIG signs Windows' installer, and this is ${system}"
    py sign-config "${SYLO_WIN_SIGN_CONFIG}" || die "SYLO_WIN_SIGN_CONFIG isn't the sign command tools/ci/win-sign.sh writes"
    sign_config="${SYLO_WIN_SIGN_CONFIG}"
  fi
  if [[ ${system} == windows ]]; then
    [[ -n ${LOCALAPPDATA:-} ]] || die "LOCALAPPDATA isn't set, so the bundler's tools folder can't be found"
    tools="$(cygpath -u -- "${LOCALAPPDATA}")/tauri"
    bundles=nsis
    # Your Sylo's runtime for a PC that hosts it (apps/home's build for Windows, `pnpm --filter @sylo/home build --out <repo>/apps/home/dist/home
    # --environment <the channel's> --system win32`), when this build made one: the setup installs it as home\ beside the app, where the agent
    # looks for home\config.capnp. A resource map whose source is a folder keeps the folder's tree under its target; the source is relative to
    # the bundler's working directory (this one, src-tauri), as Tauri reads a resource's path without its drive letter.
    if [[ -f ${root}/apps/home/dist/home/config.capnp ]]; then
      home_config="${tmpdir}/tauri.home.json"
      printf '{"bundle":{"resources":{"%s/apps/home/dist/home":"home"}}}\n' "${up}" >"${home_config}" ||
        die "cannot write the bundler's config for the home's bundle"
      log "the setup carries the home's runtime bundle (apps/home/dist/home) as home\\ beside the app"
    fi
  else
    # The bundler keeps its tools under the user's cache folder; this run's own, so none from an earlier run is taken unchecked.
    settings=(XDG_CACHE_HOME="${tmpdir}/cache" LDAI_RUNTIME_FILE="${tmpdir}/cache/tauri/runtime-x86_64")
    tools="${tmpdir}/cache/tauri"
    bundles=appimage,deb
    # The bundler also tries linuxdeploy-plugin-appimage's moving "continuous" build, which no SHA-256 can pin; with the network closed that
    # fails, as it should, and linuxdeploy uses the plugin built into it (pinned with it), whose appimagetool takes the pinned runtime
    # through LDAI_RUNTIME_FILE (--runtime-file in its log).
    log "the bundler's own try at linuxdeploy-plugin-appimage's unpinned build fails offline; linuxdeploy's built-in plugin makes the AppImage"
    # The AppImage carries GStreamer's plugins (tauri.conf.json's bundleMediaFramework): the bundler's embedded linuxdeploy-plugin-gstreamer
    # copies every file of two folders, which are here this run's own: the plugins of the three packages Ubuntu's WebKitGTK uses, and the
    # plugin scanner, whatever else the machine has installed. The bundler runs on an allowlisted environment (run_bundler), so nothing of the
    # caller's reaches linuxdeploy and its plugins but what is named there.
    check "the tools the AppImage's GStreamer plugin script runs (patchelf, file) are installed" have_commands patchelf file
    check "the plugins and scanner of libgstreamer1.0-0, gstreamer1.0-plugins-base, -good and -bad (its AAC decoder) are installed, and staged for the bundler" \
      stage_gstreamer "${tmpdir}/gst-plugins" "${tmpdir}/gst-helpers"
    stop_if_failed ". The bundler didn't run. (Install: apt-get install patchelf file libgstreamer1.0-0 gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad. The runner image has patchelf; the workflows install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev file gstreamer1.0-plugins-bad.)"
    settings+=(GSTREAMER_PLUGINS_DIR="${tmpdir}/gst-plugins" GSTREAMER_HELPERS_DIR="${tmpdir}/gst-helpers")
  fi
  seed_tools "${system}" "${tools}"
  # The bundler takes the main binary by the overlay's name (mainBinaryName), so each channel installs its own and both can be installed.
  if [[ ${facts[binary]} != sylo-desktop ]]; then cp -- "${dir}/sylo-desktop${exe}" "${dir}/${facts[binary]}${exe}" || die "cannot name the app ${facts[binary]}"; fi
  config="${tmpdir}/tauri.${channel}.json"
  printf '%s\n' "${facts[tauri_config]}" >"${config}" || die "cannot write the bundler's config"
  rm -rf -- "${dir}/bundle" "${dir}/nsis"
  check "the network is closed to the bundler" offline_holds
  stop_if_failed ". The bundler didn't run."
  [[ -f ${root}/${DESKTOP_CLI} ]] || die "no Tauri CLI in ${DESKTOP_CLI}: run pnpm install --frozen-lockfile --filter @sylo/desktop first"
  run_bundler "${system}" "${bundles}" "${config}" ${settings[@]+"${settings[@]}"} || die "tauri bundle couldn't make the ${system} installers"
  stamp_matches || die "the bundler changed a file the crate gates read (Cargo.toml?): nothing it made is kept"
  mkdir -p -- "${INSTALLERS}" || die "cannot make ${ws}/${INSTALLERS}"
  if [[ ${system} == windows ]]; then windows_installer "${dir}"; else linux_installers "${dir}"; fi
}

# The setup Tauri made, checked, then copied to target/installers/<file>_x64-setup.exe.
windows_installer() {
  local dir="$1" setup out
  setup="${dir}/bundle/nsis/${facts[name]}_${facts[windows_config]}_x64-setup.exe"
  out="${INSTALLERS}/${facts[file]}_x64-setup.exe"
  [[ -f ${setup} ]] || die "the bundler made no ${ws}/${setup}"
  check "the setup's script: per user, no administrator, the channel's identity and version, our hooks and words" \
    py nsis "$(native_path "${dir}/nsis/x64/installer.nsi")" windows/english.nsh windows/hooks.nsh "${facts[identifier]}" "${facts[name]}" \
    "${facts[windows_config]}" "${facts[windows]}"
  check "the setup runs as the person who started it (asInvoker)" py setup-exe "$(native_path "${setup}")"
  if [[ -n ${home_config} ]]; then
    check "the setup installs the home's bundle as home\\config.capnp beside the app" \
      grep -qF '"/oname=home\config.capnp"' "${dir}/nsis/x64/installer.nsi"
  fi
  check "no path of this machine in the setup" module_paths "${setup}"
  stop_if_failed ". Nothing was copied to ${ws}/${INSTALLERS}."
  cp -- "${setup}" "${out}" || die "cannot copy the setup to ${ws}/${out}"
  log "the setup is ${ws}/${out}"
}

# The .deb and the AppImage Tauri made, the .deb remade as ours, each checked, then copied to target/installers/.
linux_installers() {
  local dir="$1" deb appimage unpacked="${tmpdir}/deb" extracted="${tmpdir}/appimage" package
  local deb_out="${INSTALLERS}/${facts[file]}_amd64.deb" appimage_out="${INSTALLERS}/${facts[file]}_amd64.AppImage"
  deb="${dir}/bundle/deb/${facts[name]}_${facts[semver]}_amd64.deb"
  appimage="${dir}/bundle/appimage/${facts[name]}_${facts[semver]}_amd64.AppImage"
  package="${facts[name],,}"
  package="${package// /-}"
  [[ -f ${deb} && -f ${appimage} ]] || die "the bundler made no ${ws}/${deb} or no ${ws}/${appimage}"
  # The .deb as ours: unpacked, its control and menu entry changed (py deb-fix), packed again with root as every file's owner.
  dpkg-deb -R "${deb}" "${unpacked}" || die "dpkg-deb couldn't unpack ${ws}/${deb}"
  py deb-fix "${unpacked}" "${facts[deb]}" "${facts[identifier]}" "${facts[name]}" || die "the .deb can't be made the channel's"
  dpkg-deb --root-owner-group -Zxz --build "${unpacked}" "${tmpdir}/ours.deb" >&2 || die "dpkg-deb couldn't pack the .deb again"
  mv -- "${tmpdir}/ours.deb" "${deb}" || die "cannot replace ${ws}/${deb}"
  dpkg-deb --info "${deb}" >"${tmpdir}/deb-info.txt" && dpkg-deb --contents "${deb}" >"${tmpdir}/deb-contents.txt" ||
    die "dpkg-deb can't read ${ws}/${deb}"
  check "the .deb's fields and exactly its files, with no maintainer script" py deb "${tmpdir}/deb-info.txt" "${tmpdir}/deb-contents.txt" "${package}" \
    "${facts[deb]}" "${facts[identifier]}" "${facts[binary]}" "${facts[icon]}"
  check "the .deb's menu entry opens the app and registers no scheme" py desktop-entry \
    "${unpacked}/usr/share/applications/${facts[identifier]}.desktop" "${facts[name]}" "${facts[binary]}"
  check "no path of this machine in the .deb" py tree-paths "${unpacked}" "${root}" "$(cargo_home)" "$(rustup_home)" "${HOME:-}"
  # The AppImage: its runtime static, then unpacked by itself (as a person's machine would) in a folder of this run's own.
  check "the AppImage's runtime is static, needing no libfuse2" py elf-static "${appimage}"
  mkdir -p -- "${extracted}" && chmod +x -- "${appimage}" || die "cannot prepare to unpack ${ws}/${appimage}"
  if (cd -- "${extracted}" && "${root}/${ws}/${appimage}" --appimage-extract >/dev/null); then
    check "the AppImage holds the app, the web view's processes and its menu entry, and links nowhere outside it" py appimage \
      "${extracted}/squashfs-root" "${facts[name]}" "${facts[binary]}"
    check "no path of this machine in the AppImage" py tree-paths "${extracted}/squashfs-root" "${root}" "$(cargo_home)" "$(rustup_home)" "${HOME:-}"
  else
    failed+=("the AppImage unpacks itself (--appimage-extract)")
  fi
  stop_if_failed ". Nothing was copied to ${ws}/${INSTALLERS}."
  cp -- "${deb}" "${deb_out}" && cp -- "${appimage}" "${appimage_out}" || die "cannot copy the installers to ${ws}/${INSTALLERS}"
  log "the .deb is ${ws}/${deb_out}, the AppImage ${ws}/${appimage_out}"
}

# The keychain a CI job's identity is in (the job keychain step puts its path in SYLO_MAC_KEYCHAIN), named to security and codesign directly:
# the user's search list a step sees isn't the one an earlier step set. Empty when unset, as on a developer's own Mac.
signing_keychain=()
codesign_keychain=()
if [[ -n ${SYLO_MAC_KEYCHAIN:-} ]]; then
  signing_keychain=("${SYLO_MAC_KEYCHAIN}")
  codesign_keychain=(--keychain "${SYLO_MAC_KEYCHAIN}")
fi

# The kind (development or developer-id) and SHA-1 of the signing identity the argument names: its SHA-1, or (part of) its name, among the
# valid ones `security find-identity -v -p codesigning` lists for this user. codesign signs with the SHA-1, so no other is taken.
signing_identity() {
  # codesign finds the identity's private key only through the search list, even with --keychain, so the job keychain goes back on it here.
  if [[ -n ${SYLO_MAC_KEYCHAIN:-} ]]; then
    local -a listed=()
    local line
    while IFS= read -r line; do
      line="${line#"${line%%[![:space:]]*}"}" line="${line#\"}" line="${line%\"}"
      [[ -z ${line} || ${line} == "${SYLO_MAC_KEYCHAIN}" ]] || listed+=("${line}")
    done < <(security list-keychains -d user)
    security list-keychains -d user -s "${SYLO_MAC_KEYCHAIN}" ${listed[@]+"${listed[@]}"} || die "security couldn't put ${SYLO_MAC_KEYCHAIN} on the search list"
  fi
  if ! security find-identity -v -p codesigning ${signing_keychain[@]+"${signing_keychain[@]}"} >"${tmpdir}/identities.txt" 2>&1; then
    cat -- "${tmpdir}/identities.txt" >&2
    return 1
  fi
  py identity "${tmpdir}/identities.txt" "$1"
}

# The name of the check that the signature is of a kind.
signature_check() {
  case $1 in
    adhoc) printf '%s\n' "an ad-hoc signature under the hardened runtime" ;;
    development) printf '%s\n' "an Apple Development signature under the hardened runtime" ;;
    developer-id) printf '%s\n' "a Developer ID signature under the hardened runtime, with a secure timestamp" ;;
  esac
}

# codesign's account of the app's signature, which must be of that kind, under the hardened runtime and no other flag.
signature_kind() {
  local details
  if ! details="$(codesign --display --verbose=2 "$1" 2>&1)"; then
    log "${details}"
    return 1
  fi
  printf '%s\n' "${details}" >"${tmpdir}/signature.txt"
  if ! py signature "${tmpdir}/signature.txt" "$2"; then
    log "codesign describes another signature: ${details}"
    return 1
  fi
}

# The entitlements as codesign reads them from the signature of the app $1 of kind $2, which must be DESKTOP_ENTITLEMENTS alone and no
# profile; for a channel's Developer ID build, those two and the three its embedded profile grants, and a profile that is this app's, the
# one committed for its channel, grants them and hasn't expired.
signed_entitlements() {
  local profile
  local -a profile_flag=()
  [[ -z ${owner} ]] || profile_flag=(development)
  if ! codesign --display --entitlements - --xml "$1" >"${tmpdir}/entitlements.plist" 2>"${tmpdir}/entitlements.log"; then
    cat -- "${tmpdir}/entitlements.log" >&2
    return 1
  fi
  if keychain_channel "$2"; then
    if [[ ! -f $1/Contents/embedded.provisionprofile ]]; then
      log "the app carries no provisioning profile, which the Keychain group needs"
      return 1
    fi
    profile_plist "$1/Contents/embedded.provisionprofile" "${tmpdir}/embedded.plist" || return 1
    py profile "${tmpdir}/embedded.plist" "${facts[identifier]}" ${profile_flag[@]+"${profile_flag[@]}"} || return 1
    profile="$(channel_profile)" || return 1
    cmp -s -- "$1/Contents/embedded.provisionprofile" "${profile}" || {
      log "the embedded provisioning profile isn't ${profile}"
      return 1
    }
    # The certificate that signed it (codesign's first), which the profile must list.
    rm -f -- "${tmpdir}/signer0"
    codesign --display --extract-certificates="${tmpdir}/signer" "$1" >&2 || return 1
    py channel-entitlements "${tmpdir}/entitlements.plist" "${tmpdir}/embedded.plist" "${facts[identifier]}" "${tmpdir}/signer0" ${profile_flag[@]+"${profile_flag[@]}"}
    return
  fi
  if [[ -e $1/Contents/embedded.provisionprofile ]]; then
    log "the app carries a provisioning profile, which only a channel's Developer ID build has"
    return 1
  fi
  py entitlements "${tmpdir}/entitlements.plist" "${DESKTOP_ENTITLEMENTS[@]}"
}

# `desktop notarize <zip>`, on macOS: the Sylo.app `desktop bundle` signed with a Developer ID, notarized by Apple, its ticket stapled to it
# so Gatekeeper needn't ask Apple when it first opens, checked as Gatekeeper checks a download, then zipped with ditto to <zip>. It notarizes
# with an App Store Connect team API key: SYLO_MAC_NOTARY_KEY_ID, SYLO_MAC_NOTARY_ISSUER_ID and SYLO_MAC_NOTARY_KEY, the .p8's text, which
# goes to a file only this run can read, removed when it ends. With `--channel <c> --run <n>` it is that channel's app, the one `desktop bundle`
# made for the same channel and run (<name>.app), checked as the later steps check it.
readonly NOTARY_TIMEOUT=45m
notary=()
need_notary_key() {
  [[ ${SYLO_MAC_NOTARY_KEY_ID:-} =~ ^[0-9A-Z]{10}$ && ${SYLO_MAC_NOTARY_ISSUER_ID:-} =~ ^[0-9a-fA-F-]{36}$ && -n ${SYLO_MAC_NOTARY_KEY:-} ]] ||
    die "notarizing needs an App Store Connect team API key: SYLO_MAC_NOTARY_KEY_ID, SYLO_MAC_NOTARY_ISSUER_ID and the .p8 in SYLO_MAC_NOTARY_KEY"
}

# The key in a file only this run can read, removed when it ends, and notarytool's options naming it in `notary`.
notary_key() {
  local key="${tmpdir}/AuthKey_${SYLO_MAC_NOTARY_KEY_ID}.p8"
  (umask 077 && printf '%s\n' "${SYLO_MAC_NOTARY_KEY}" >"${key}") || die "cannot write the notary key to a file"
  # Nothing started from here on needs the key's text in its environment.
  unset SYLO_MAC_NOTARY_KEY
  notary=(--key "${key}" --key-id "${SYLO_MAC_NOTARY_KEY_ID}" --issuer "${SYLO_MAC_NOTARY_ISSUER_ID}")
}

# Sends <file> (a zip of the app, or the DMG) to Apple's notary service and waits for its answer: 0 when Apple accepted it; otherwise Apple's
# log of why, and 1.
notary_submit() {
  local file="$1" what="$2" submission
  log "sending ${what} to Apple's notary service, and waiting up to ${NOTARY_TIMEOUT} for its answer"
  xcrun notarytool submit "${file}" "${notary[@]}" --wait --timeout "${NOTARY_TIMEOUT}" --output-format json \
    >"${tmpdir}/submission.json" || log "notarytool submit failed"
  # notarytool can exit 0 for an upload Apple found invalid, so the answer's status decides. Its log says why, and holds no secret.
  if ! submission="$(py notary "${tmpdir}/submission.json")"; then
    submission="${submission//$'\r'/}"
    if [[ -n ${submission} ]]; then
      xcrun notarytool log "${submission}" "${notary[@]}" >&2 || log "notarytool couldn't fetch the log of submission ${submission}"
    fi
    return 1
  fi
}

notarize_desktop() {
  local app="${DESKTOP_BUNDLE}" out="$1" found
  [[ "$(uname -s)" == Darwin ]] || die "notarizing Sylo.app needs macOS: run tools/ci/rust.sh desktop notarize on a Mac"
  [[ ${out} == /*.zip ]] || die "usage: tools/ci/rust.sh desktop notarize <zip>, the absolute path of the zip to write the notarized app to"
  need_notary_key
  if [[ -n ${channel} ]]; then
    load_facts
    found="$(channel_bundle)" || exit 1
    read -r app <<<"${found}"
  fi
  [[ -f ${app}/Contents/Info.plist ]] || die "no ${ws}/${app} to notarize: run tools/ci/rust.sh desktop bundle first, with a Developer ID identity"
  rm -f -- "${out}"
  check "the signature, strictly" codesign --verify --strict --verbose=2 "${app}"
  check "$(signature_check developer-id)" signature_kind "${app}" developer-id
  check "exactly the entitlements the app needs" signed_entitlements "${app}" developer-id
  stop_if_failed ". Nothing was sent to Apple."
  notary_key
  ditto -c -k --keepParent "${app}" "${tmpdir}/Sylo.app.zip" || die "ditto couldn't zip ${ws}/${app} for the notary service"
  notary_submit "${tmpdir}/Sylo.app.zip" "${ws}/${app}" || die "Apple didn't notarize ${ws}/${app}. ${out} wasn't written."
  xcrun stapler staple "${app}" >&2 || die "stapler couldn't staple the notarization ticket to ${ws}/${app}. ${out} wasn't written."
  check "the signature, strictly, with the ticket stapled" codesign --verify --strict --verbose=2 "${app}"
  check "the stapled ticket" xcrun stapler validate "${app}"
  check "Gatekeeper accepts it as notarized Developer ID" gatekeeper "${app}"
  # syspolicy_check came with macOS 14.
  if command -v syspolicy_check >/dev/null; then
    check "syspolicy_check finds it ready to distribute" syspolicy_check distribution "${app}"
  fi
  stop_if_failed ". ${out} wasn't written."
  # As CI zips the ad-hoc app: the executable's mode kept, and no extended attributes, whose ._ files a plain unzip adds, breaking the seal.
  ditto -c -k --norsrc --noextattr --noacl --keepParent "${app}" "${out}" || die "ditto couldn't zip the notarized app to ${out}"
  log "the app in ${ws}/${app} is notarized, its ticket stapled, and zipped to ${out}"
}

# `desktop notarize-dmg --channel <c> --run <n>`, on macOS: the channel's DMG, which `desktop dmg` made from the notarized, stapled app and
# signed with a Developer ID, notarized by Apple in turn and its ticket stapled to it, so a download opens with the one prompt and no question
# to Apple first; checked as Gatekeeper checks a downloaded disk image. The same notary key as `desktop notarize`. A DMG that fails is removed.
notarize_dmg_desktop() {
  local found app arch dmg
  [[ "$(uname -s)" == Darwin ]] || die "notarizing the DMG needs macOS: run tools/ci/rust.sh desktop notarize-dmg on a Mac"
  need_notary_key
  load_facts
  found="$(channel_bundle)" || exit 1
  { read -r app && read -r arch; } <<<"${found}"
  dmg="${INSTALLERS}/${facts[file]}_${arch}.dmg"
  [[ -f ${dmg} ]] || die "no ${ws}/${dmg} to notarize: run tools/ci/rust.sh desktop dmg first, with a Developer ID identity"
  check "the DMG's Developer ID signature, with a secure timestamp" dmg_signature "${dmg}"
  stop_if_failed ". Nothing was sent to Apple."
  notary_key
  notary_submit "${dmg}" "${ws}/${dmg}" || { rm -f -- "${dmg}"; die "Apple didn't notarize ${ws}/${dmg}. It was removed."; }
  xcrun stapler staple "${dmg}" >&2 || { rm -f -- "${dmg}"; die "stapler couldn't staple the ticket to ${ws}/${dmg}. It was removed."; }
  check "the DMG's signature, strictly, with the ticket stapled" codesign --verify --strict --verbose=2 "${dmg}"
  check "the DMG's stapled ticket" xcrun stapler validate "${dmg}"
  check "Gatekeeper opens the DMG as notarized Developer ID" gatekeeper "${dmg}" open
  if ((${#failed[@]} > 0)); then rm -f -- "${dmg}"; fi
  stop_if_failed ". ${ws}/${dmg} was removed."
  log "the DMG ${ws}/${dmg} is notarized and its ticket stapled"
}

# Gatekeeper's verdict on the app (or, with `open`, a disk image as a download opens it): accepted, as notarized Developer ID. A Mac with Gatekeeper's assessments turned off accepts anything and
# says so (override=security disabled): there it can't judge, so this warns, and the stapled ticket and syspolicy_check stand in.
gatekeeper() {
  local verdict off="Gatekeeper's assessments are off on this Mac, so it couldn't judge the app: the stapled ticket and syspolicy_check stand in"
  local -a assess=(--type execute)
  if [[ ${2:-} == open ]]; then assess=(--type open --context context:primary-signature); fi
  if ! verdict="$(spctl --assess "${assess[@]}" -vv "$1" 2>&1)"; then
    log "${verdict}"
    return 1
  fi
  log "${verdict}"
  if grep -qx 'override=security disabled' <<<"${verdict}"; then
    if [[ ${GITHUB_ACTIONS:-} == true ]]; then printf '::warning::%s\n' "${off}"; else log "warning: ${off}"; fi
    return 0
  fi
  grep -qx 'source=Notarized Developer ID' <<<"${verdict}"
}

main() {
  local root cache ws=crypto up=..
  local -a shipped=("${SHIPPED[@]}") proc_macros=("${PROC_MACROS[@]}")
  trap cleanup EXIT
  # From the script's own place, not git's: a Docker build calls `wasm` from a copy of the repository without its .git.
  root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)" || die "cannot find the repository's root from ${BASH_SOURCE[0]}"
  refuse_environment
  # The lock's toolchain (tools/ci/toolchain/lock.json), which a runner or an image already holds: installed only when it is not, and the lock's network bounds.
  "${root}/tools/ci/toolchain.sh" ensure >&2 || die "this machine does not hold the pinned toolchain (tools/ci/toolchain/lock.json)"
  CARGO_NET_RETRY="$("${root}/tools/ci/toolchain.sh" get cargo.netRetry)" || die "cannot read cargo.netRetry from the toolchain lock"
  CARGO_HTTP_TIMEOUT="$("${root}/tools/ci/toolchain.sh" get cargo.httpTimeoutSeconds)" || die "cannot read cargo.httpTimeoutSeconds from the toolchain lock"
  export CARGO_NET_RETRY CARGO_HTTP_TIMEOUT
  if [[ ${1:-} == desktop ]]; then
    shift
    ws=apps/desktop/src-tauri
    up=../../..
    shipped=("${DESKTOP_SHIPPED[@]}")
    proc_macros=("${DESKTOP_PROC_MACROS[@]}")
  fi
  # rustup takes the pinned toolchain from <workspace>/rust-toolchain.toml, which it finds only from the current directory up.
  cd -- "${root}/${ws}" || die "cannot enter ${root}/${ws}"
  refuse_outside_config
  refuse_patches
  refuse_deny_extras
  python3 -I -c 'import sys, tomllib' 2>/dev/null || die "python3 3.11 or later not found: the checks that read TOML, JSON and the module need it"
  refuse_toolchain
  tmpdir="$(mktemp -d)" || die "mktemp failed"
  cache="${RUNNER_TEMP:-${root}/node_modules/.cache}"
  case "${1:-}" in
    install-vet)
      install_vet "${cache}"
      return
      ;;
    vet)
      shift
      install_vet "${cache}"
      vet "$@"
      return
      ;;
    deny)
      shift
      install_deny "${cache}"
      deny "$@"
      return
      ;;
  esac
  if [[ ${ws} != crypto ]]; then
    case "${1:-}" in
      "")
        run_gates published
        log "the desktop app's crate gates passed; the app may be built from these inputs here"
        ;;
      gates)
        run_gates
        log "the desktop app's crate gates passed, but for the audit sets as published; the app may be built from these inputs here"
        ;;
      lint)
        (($# == 1)) || die "desktop lint takes no option"
        desktop_lint
        ;;
      version | build | bundle | dmg | updater-tarball | installers | home-component)
        desktop_options "$@"
        case $1 in
          home-component) home_component_desktop ;;
          version) version_desktop ;;
          build) build_desktop ;;
          bundle) bundle_desktop ;;
          dmg) dmg_desktop ;;
          updater-tarball) updater_tarball_desktop ;;
          installers) installers_desktop ;;
        esac
        ;;
      notarize)
        # The zip comes first, then the channel's options as bundle took them: a channel's app is the one `desktop bundle` made for it.
        desktop_options notarize "${@:3}"
        notarize_desktop "${2:-}"
        ;;
      notarize-dmg)
        desktop_options "$@"
        notarize_dmg_desktop
        ;;
      *) die "no desktop mode named ${1}: gates, lint, version, build, bundle, dmg, updater-tarball, installers, home-component, notarize, notarize-dmg, vet or deny, or none for the gates" ;;
    esac
    return
  fi
  case "${1:-}" in
    gates)
      run_gates
      log "the crate gates passed, but for the audit sets as published; the module may be built from these inputs here"
      return
      ;;
    guard)
      run_gates published
      release_guard_here || die "the release guard refuses: no release on an exemption the list doesn't accept, or under a policy that asks less"
      log "the release guard passed"
      return
      ;;
    wasm)
      build_module "${2:-all}"
      return
      ;;
    mobile)
      build_mobile "${2:-}" "${3:-}"
      return
      ;;
    origins)
      # The check alone, for a build that ships what another made (eas-ship.sh): `origins <artifact>...`
      [[ $# -gt 1 ]] || die "origins takes the artifacts to read"
      only_key_origins "${@:2}" || die "an artifact holds a key page origin rule 249 does not name"
      return
      ;;
    "") ;;
    *) die "no mode named ${1}: gates, guard, wasm, mobile, origins, vet or deny, or none for all of it" ;;
  esac
  run_gates published
  check "the release guard passes the real store, and refuses the stores that got past it and a list that isn't exact" guard_refuses_bypasses
  check "a build that ships refuses without the gates' pass on its inputs, or with the test-only inputs" shipped_refuses
  check "every run refuses an environment, a toolchain pin or a workspace that would change it" environment_refuses
  check "rustfmt" cargo fmt --all --check
  check "nothing switches off the Clippy bans or hides code from Clippy, no member's build script, and no other Clippy config" \
    lint_escapes "${tmpdir}/metadata.json"
  check "the scan refuses what it must, wherever it sits under crypto/" lint_refuses
  check "clippy, which flags every ban in the clippy_bans examples and nothing else" clippy_bans
  check "clippy as the modules ship, which flags every ban in the clippy_bans_shipped example and nothing else" clippy_shipped
  check "tests" denied cargo test --frozen --workspace
  check "docs" denied env RUSTDOCFLAGS="-D warnings" cargo doc --frozen --workspace --no-deps --document-private-items
  check "clippy (core, wasm32)" denied cargo clippy --frozen -p sylo-crypto-core --target wasm32-unknown-unknown -- "${FORBID[@]}"
  check "clippy (wasm, wasm32)" denied cargo clippy --frozen -p sylo-crypto-wasm --target wasm32-unknown-unknown --all-features -- "${FORBID[@]}"
  check "no test-only inputs in release builds" no_test_inputs
  check "the WebAssembly module, with no path of this machine" denied build_wasm --frozen all
  check "the release modules are the same bytes built again, from a clean copy at another path" module_repeats
  # The module's own tests, in Node and in workerd: the API, every vector case the core runs, and the size budget.
  check "the WebAssembly module's tests (Node, workerd)" pnpm --dir "${root}" --filter @sylo/crypto test
  stop_if_failed
  log "all Rust checks passed"
}

if [[ ${BASH_SOURCE[0]} == "${0}" ]]; then main "$@"; fi
