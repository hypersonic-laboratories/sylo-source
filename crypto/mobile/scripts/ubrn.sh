#!/usr/bin/env bash
# Regenerates this package's bindings with uniffi-bindgen-react-native (ubrn): the TypeScript in ts/generated, the C++ in cpp/, and the turbo
# module's glue in android/ and ios/, from the interface the Rust crate exports. Run it after changing that interface: while the bindings and
# the library disagree, their checksums differ and the check app fails on a phone. The files ubrn.config.yaml keeps stay as they are.
#
# ubrn's command line is Rust source inside its npm package, which ships no lock file. This builds it once per version, from a copy of that
# source, with crypto/mobile/ubrn.Cargo.lock (every crate at least 7 days old when pinned), so every crate it compiles is the version and
# checksum the lock names. A clang-format that changes nothing stands in for any on PATH, so the output is the same on every machine.
# Usage: crypto/mobile/scripts/ubrn.sh. It needs Node, rustup and the workspace installed.
set -Eeuo pipefail
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)); then
  printf 'error: bash 4.4 or later required, found %s\n' "${BASH_VERSION}" >&2
  exit 1
fi
shopt -s inherit_errexit
unset CDPATH

log() { printf '%s\n' "$*" >&2; }
die() {
  log "error: $*"
  exit 1
}

main() {
  local root package source version toolchain cache exe="" library shim
  root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
  package="${root}/crypto/mobile"
  case "$(uname -s)" in MINGW* | MSYS*) exe=.exe ;; esac
  source="$(cd -- "${package}" && node -p 'require("node:path").dirname(require.resolve("uniffi-bindgen-react-native/package.json"))')" ||
    die "uniffi-bindgen-react-native isn't installed: run pnpm install"
  version="$(node -p 'require(process.argv[1]).version' "${source}/package.json")"
  grep -q -x "version = \"${version}\"" "${package}/ubrn.Cargo.lock" ||
    die "ubrn.Cargo.lock pins another ubrn than the installed ${version}: resolve and age its crates again for this version"
  toolchain="$(sed -n -e 's/^channel = "\(.*\)"$/\1/p' "${root}/crypto/rust-toolchain.toml")"
  cache="${root}/node_modules/.cache/ubrn-${version}"

  if [[ ! -x ${cache}/bin/ubrn${exe} ]]; then
    log "building ubrn ${version} from its source, once for this version"
    rm -rf -- "${cache}/src"
    mkdir -p -- "${cache}/src" "${cache}/bin"
    # A copy: the package's own files are the package manager's store, which a build must not write to.
    cp -R -- "${source}/." "${cache}/src/"
    cp -- "${package}/ubrn.Cargo.lock" "${cache}/src/Cargo.lock"
    (cd -- "${cache}/src" && cargo "+${toolchain}" build --locked --release -p uniffi-bindgen-react-native --no-default-features \
      --target-dir "${cache}/target") || die "ubrn ${version} failed to build"
    cp -- "${cache}/target/release/uniffi-bindgen-react-native${exe}" "${cache}/bin/ubrn${exe}"
  fi

  # The interface is read from a build of the crate for this machine.
  (cd -- "${root}/crypto" && cargo build --locked -p sylo-crypto-mobile --lib) || die "the crate failed to build"
  library="${root}/crypto/target/debug/libsylo_crypto_mobile.a"
  if [[ -n ${exe} ]]; then library="${root}/crypto/target/debug/sylo_crypto_mobile.lib"; fi

  shim="$(mktemp -d)"
  printf '#!/bin/sh\nexit 0\n' >"${shim}/clang-format"
  printf '@exit /b 0\r\n' >"${shim}/clang-format.cmd"
  chmod +x -- "${shim}/clang-format"
  (cd -- "${package}" && PATH="${shim}:${PATH}" "${cache}/bin/ubrn${exe}" generate all --config ubrn.config.yaml "${library}") ||
    die "ubrn failed to generate the bindings"
  rm -rf -- "${shim}"
  log "the bindings are generated; review the diff and commit it with the change to the interface"
}

main "$@"
