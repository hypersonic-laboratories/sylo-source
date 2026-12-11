#!/usr/bin/env bash
# The pinned Rust toolchain every Rust job runs on (tools/ci/toolchain/lock.json; docs/ops/ci.md, "The toolchain"). One lock names the release by its
# manifest hash and compiler commit, the components and targets, rustup, the two tools the crate gates run, and cargo's network bounds. Usage:
#   tools/ci/toolchain.sh verify          fails, naming what differs, unless this machine holds exactly the lock's toolchain; no network, under a second
#   tools/ci/toolchain.sh ensure          verify; only when it fails, install the lock's toolchain (rustup itself from its pinned build when absent), then verify
#   tools/ci/toolchain.sh pin             the install of the toolchain the current folder's rust-toolchain.toml pins (`rustup toolchain install`), under the same lock
#   tools/ci/toolchain.sh digest          the lock's sha256, which keys a runner's toolchain folder and an image's tag
#   tools/ci/toolchain.sh get <a.b.c>     one value of the lock (a string or number), for the scripts and the image build
# A job that finds the toolchain installed never asks the network for it: a static.rust-lang.org outage or a missing rustup is a red `verify` in
# seconds, not a failure in the middle of a build. It needs bash 4.4, Python 3.11 and, to install, curl.
set -Eeuo pipefail
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)); then
  printf 'toolchain: bash 4.4 or later required, found %s\n' "${BASH_VERSION}" >&2
  exit 1
fi
shopt -s inherit_errexit
unset CDPATH
readonly INSTALL_ATTEMPTS=3
readonly INSTALL_PAUSE=10

log() { printf '%s\n' "$*" >&2; }
die() {
  log "toolchain: $*"
  exit 1
}

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)" || die "cannot find this script's folder"
# Every download is bounded: a stalled connection fails (and retries) instead of holding the job.
readonly CURL_BOUNDS=(--connect-timeout 20 --max-time 300 --speed-limit 102400 --speed-time 30)
# A test points this at a lock of its own; nothing else sets it.
lock="${SYLO_TOOLCHAIN_LOCK:-${here}/toolchain/lock.json}"
[[ -f ${lock} ]] || die "no lock at ${lock}"

# Python writes its output as bytes: on Windows print() ends a line with CRLF, and the carriage return rode into every value and each
# --component and --target rustup was given, which it then called unavailable.
# The lock's value at a dotted path: a string or number, and nothing else, so a typo fails instead of printing a blank.
get() {
  python3 -I -c '
import json, sys
node = json.load(open(sys.argv[1]))
for part in sys.argv[2].split("."):
    if not isinstance(node, dict) or part not in node:
        sys.exit("the lock has no " + sys.argv[2])
    node = node[part]
if isinstance(node, bool) or not isinstance(node, (str, int)):
    sys.exit("the lock value at " + sys.argv[2] + " is not a string or a number")
sys.stdout.buffer.write((str(node) + "\n").encode())
' "${lock}" "$1" || die "cannot read $1 from the lock"
}

# The lock's list at a dotted path, one item a line.
list() {
  python3 -I -c '
import json, sys
node = json.load(open(sys.argv[1]))
for part in sys.argv[2].split("."):
    node = node[part]
sys.stdout.buffer.write(("\n".join(node) + "\n").encode())
' "${lock}" "$1" || die "cannot read the list $1 from the lock"
}

digest() { python3 -I -c 'import hashlib, sys; sys.stdout.buffer.write((hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest() + "\n").encode())' "${lock}"; }

host_triple() {
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) echo x86_64-unknown-linux-gnu ;;
    Linux-aarch64 | Linux-arm64) echo aarch64-unknown-linux-gnu ;;
    Darwin-arm64) echo aarch64-apple-darwin ;;
    Darwin-x86_64) echo x86_64-apple-darwin ;;
    *) echo "" ;;
  esac
}

# Prints each way this machine differs from the lock, one a line; no output is a match. Reads only local files.
differences() {
  local channel commit found component target installed stamp
  channel="$(get rust.channel)"
  commit="$(get rust.rustcCommit)"
  if ! command -v rustup >/dev/null 2>&1; then
    echo "rustup is not on PATH"
    return
  fi
  if ! found="$(rustc "+${channel}" -vV 2>/dev/null)"; then
    echo "toolchain ${channel} is not installed"
    return
  fi
  if ! grep -q "^commit-hash: ${commit}\$" <<<"${found}"; then
    echo "rustc ${channel} is not the pinned build (commit ${commit}): $(grep '^commit-hash:' <<<"${found}")"
  fi
  # An image records the sha256 of the lock it was made from. A checkout whose lock has moved on since the host's image was built differs here. The image's
  # own registry digest is not knowable from inside it (a manifest cannot hold its own hash), so the lock's digest is what identifies the image.
  stamp="${SYLO_TOOLCHAIN_STAMP:-/opt/sylo/lock.digest}"
  if [[ -f ${stamp} && "$(cat -- "${stamp}")" != "$(digest)" ]]; then
    echo "this host's image was made from lock $(cut -c1-12 "${stamp}"), not the checkout's lock $(digest | cut -c1-12); rebuild the runner image"
  fi
  installed="$(rustup component list --installed --toolchain "${channel}" 2>/dev/null || true)"
  while IFS= read -r component; do
    grep -q "^${component}-" <<<"${installed}" || echo "component ${component} is missing"
  done < <(list rust.components)
  installed="$(rustup target list --installed --toolchain "${channel}" 2>/dev/null || true)"
  while IFS= read -r target; do
    grep -qx "${target}" <<<"${installed}" || echo "target ${target} is missing"
  done < <(list rust.targets)
}

verify() {
  local problems
  problems="$(differences)"
  if [[ -n ${problems} ]]; then
    log "toolchain: this machine does not hold the lock's toolchain (lock $(digest | cut -c1-12)):"
    sed 's/^/  /' <<<"${problems}" >&2
    return 1
  fi
  log "toolchain: ok, rust $(get rust.channel) (commit $(get rust.rustcCommit | cut -c1-9)), lock $(digest | cut -c1-12)"
}

# rustup from its pinned build, for a host the lock names; checked against the lock's hash before it runs. Windows and any other host install
# rustup with their runner's provisioning, which the preflight checks.
bootstrap_rustup() {
  local triple version sha file work
  triple="$(host_triple)"
  [[ -n ${triple} ]] || die "rustup is missing and this host's rustup-init is not pinned in the lock; install rustup with the runner's provisioning"
  version="$(get rustup.version)"
  sha="$(get "rustup.initSha256.${triple}")"
  work="$(mktemp -d)" || die "mktemp failed"
  file="${work}/rustup-init"
  curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 5 --retry-all-errors "${CURL_BOUNDS[@]}" \
    --output "${file}" -- \
    "https://static.rust-lang.org/rustup/archive/${version}/${triple}/rustup-init" || die "download failed: rustup-init ${version}"
  if ! printf '%s  %s\n' "${sha}" "${file}" | sha256sum --check --strict --status; then
    rm -rf -- "${work}"
    die "checksum mismatch: rustup-init ${version} for ${triple}"
  fi
  chmod +x "${file}"
  "${file}" -y --no-modify-path --profile minimal --default-toolchain none >&2 || die "rustup-init failed"
  rm -rf -- "${work}"
  export PATH="${CARGO_HOME:-${HOME:?}/.cargo}/bin:${PATH}"
  # A CI job's later steps start a fresh shell: without this, rust.sh finds no rustup on a host that had none (some owned runners).
  if [[ -n ${GITHUB_PATH:-} ]]; then printf '%s\n' "${CARGO_HOME:-${HOME:?}/.cargo}/bin" >>"${GITHUB_PATH}"; fi
  command -v rustup >/dev/null 2>&1 || die "rustup is not on PATH after its install (CARGO_HOME ${CARGO_HOME:-${HOME}/.cargo})"
}

# The release's manifest must be the one the lock pins before rustup installs from it: a changed or swapped manifest installs nothing.
check_manifest() {
  local channel want got
  channel="$(get rust.channel)"
  want="$(get rust.manifestSha256)"
  got="$(curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 5 --retry-all-errors "${CURL_BOUNDS[@]}" -- \
    "https://static.rust-lang.org/dist/channel-rust-${channel}.toml.sha256" | cut -d' ' -f1)" || return 2
  [[ ${got} == "${want}" ]] || {
    log "toolchain: the manifest of rust ${channel} hashes to ${got:-nothing}, the lock pins ${want}; nothing installed"
    return 1
  }
}

# Runner slots on one box share one RUSTUP_HOME, and two jobs installing the same release there at once break each other (a rename of the
# half-downloaded file fails, and a half-installed toolchain has no cargo). Every install takes this lock, a directory because mkdir is atomic on every
# host (macOS and Git Bash have no flock); a lock whose owner is gone, or older than the limit, is taken over.
readonly LOCK_WAIT=1200
readonly LOCK_STALE=1800
lock_dir() { printf '%s\n' "${RUSTUP_HOME:-${HOME:?}/.rustup}/.sylo-install.lock"; }

lock_age() {
  local now mtime
  now="$(date +%s)"
  mtime="$(python3 -I -c 'import os, sys; print(int(os.stat(sys.argv[1]).st_mtime))' "$1" 2>/dev/null)" || mtime="${now}"
  echo "$((now - mtime))"
}

take_lock() {
  local dir waited=0 owner
  dir="$(lock_dir)"
  mkdir -p -- "$(dirname -- "${dir}")"
  while ! mkdir -- "${dir}" 2>/dev/null; do
    owner="$(cat -- "${dir}/pid" 2>/dev/null || true)"
    if [[ -n ${owner} ]] && ! kill -0 "${owner}" 2>/dev/null; then
      log "toolchain: the install lock's owner (${owner}) is gone; taking it over"
      rm -rf -- "${dir}"
      continue
    fi
    if (($(lock_age "${dir}") > LOCK_STALE)); then
      log "toolchain: the install lock is older than ${LOCK_STALE} seconds; taking it over"
      rm -rf -- "${dir}"
      continue
    fi
    ((waited < LOCK_WAIT)) || die "another install held ${dir} for ${LOCK_WAIT} seconds"
    ((waited > 0)) || log "toolchain: another job is installing a toolchain here; waiting for it"
    sleep 5
    waited=$((waited + 5))
  done
  echo "$$" >"${dir}/pid"
  trap 'rm -rf -- "$(lock_dir)"' EXIT
}

install_toolchain() {
  local channel args=() item status
  channel="$(get rust.channel)"
  command -v rustup >/dev/null 2>&1 || bootstrap_rustup
  args=(toolchain install "${channel}" --profile "$(get rust.profile)" --no-self-update)
  while IFS= read -r item; do args+=(--component "${item}"); done < <(list rust.components)
  while IFS= read -r item; do args+=(--target "${item}"); done < <(list rust.targets)
  local attempt=1
  while :; do
    status=0
    check_manifest || status=$?
    if ((status == 1)); then return 1; fi
    if ((status == 0)); then
      status=0
      rustup "${args[@]}" >&2 || status=$?
      if ((status == 0)); then return 0; fi
    fi
    if ((attempt >= INSTALL_ATTEMPTS)); then
      log "toolchain: the install failed ${attempt} times; giving up"
      return 1
    fi
    log "toolchain: the install failed; trying again in $((INSTALL_PAUSE * attempt)) seconds (attempt $((attempt + 1)) of ${INSTALL_ATTEMPTS})"
    sleep "$((INSTALL_PAUSE * attempt))"
    attempt=$((attempt + 1))
  done
}

ensure() {
  if verify 2>/dev/null; then return 0; fi
  # Whoever held the lock may have finished the install while this job waited: look again before installing.
  take_lock
  if verify 2>/dev/null; then return 0; fi
  log "toolchain: installing the lock's toolchain"
  install_toolchain || die "the install did not complete"
  verify
}

case "${1:-}" in
  verify) verify ;;
  ensure) ensure ;;
  digest) digest ;;
  pin)
    take_lock
    rustup toolchain install >&2
    ;;
  get)
    [[ -n ${2:-} ]] || die "usage: toolchain.sh get <a.b.c>"
    get "$2"
    ;;
  *) die "usage: toolchain.sh verify | ensure | pin | digest | get <a.b.c>" ;;
esac
