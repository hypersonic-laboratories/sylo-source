#!/usr/bin/env bash
# The crypto core's release module, built where any machine with Docker builds the same bytes: inside the pinned toolchain image
# (tools/ci/module-image.json names it by digest), from the commit's own files at a fixed path, nothing built before, and with the network
# cut before our graph compiles. The module depends on the compiler's host: the pinned compiler on macOS or Windows makes another module than
# on Linux x86_64, where the checkout's path, the toolchain's folders, the user and an earlier build change nothing (apps/keys/SIGNING.md).
# So a signer builds here, and compares with CI's module, which a Linux x86_64 runner built with the same toolchain. Usage:
#   tools/ci/module.sh reference    the pinned image, <repository>@sha256:<digest>; fails while none is pinned
#   tools/ci/module.sh build <out> [--key-page] [--unmerged] [--image <image>]
#                                   HEAD's release module into <out>/sylo_crypto.wasm, or with --key-page the key page's release module (the
#                                   one a key page signer signs) into <out>/sylo_crypto_key_page.wasm; on stdout `sha256 <hash>` of that file,
#                                   then `commit <sha>, image <reference>`. HEAD must be on origin/main or origin/production, as a signer builds
#                                   a merged commit; --unmerged builds any commit, for a trial. --image builds in a local image instead (one
#                                   built from the Containerfile), to check the pinned one against: its module is written as
#                                   sylo_crypto.UNPINNED.wasm (sylo_crypto_key_page.UNPINNED.wasm), never to sign from
# It needs bash 4.4, Python 3.11, git and Docker, and the network for the image, Node and the crates, whose gates run first.
set -Eeuo pipefail
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)); then
  printf 'module: bash 4.4 or later required, found %s\n' "${BASH_VERSION}" >&2
  exit 1
fi
shopt -s inherit_errexit
unset CDPATH

# The checkout's place inside the container: constant, so every build sees the same paths.
readonly INSIDE=/sylo
# What the gates and the module's build read: the workspace, the scripts and the allowlist beside them, and the settings the gates take.
readonly INPUTS=(crypto tools pnpm-workspace.yaml .nvmrc)
readonly PLATFORM=linux/amd64
# Each of these would move the build without a word: another pin or lock (toolchain.sh reads the last two on the host), or another Docker.
readonly OVERRIDES=(SYLO_MODULE_IMAGE_PIN SYLO_TOOLCHAIN_LOCK SYLO_TOOLCHAIN_STAMP DOCKER_HOST DOCKER_CONTEXT)
container=""
work=""

log() { printf '%s\n' "$*" >&2; }
die() {
  log "module: $*"
  exit 1
}
cleanup() {
  local rc=$?
  if [[ -n ${container} ]]; then docker rm --force "${container}" >/dev/null 2>&1 || true; fi
  if [[ -n ${work} ]]; then rm -rf -- "${work}"; fi
  exit "${rc}"
}

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)" || die "cannot find the repository's root"
# The pin is this file and no other: nothing in the environment names another. A test sources this script and sets the variable itself.
pin="${root}/tools/ci/module-image.json"

refuse_overrides() {
  local name found=()
  for name in "${OVERRIDES[@]}"; do
    if [[ -n ${!name+set} ]]; then found+=("${name}"); fi
  done
  if ((${#found[@]} > 0)); then die "the environment would change which image, pin or Docker this uses; unset: ${found[*]}"; fi
}

# The pin's value at a dotted path, a string; blank for null, as the image's digest is until one is pinned.
value() {
  python3 -I -c '
import json, sys
node = json.load(open(sys.argv[1]))
for part in sys.argv[2].split("."):
    if not isinstance(node, dict) or part not in node:
        sys.exit("the pin has no " + sys.argv[2])
    node = node[part]
if node is not None and not isinstance(node, str):
    sys.exit("the pin value at " + sys.argv[2] + " is not a string")
sys.stdout.buffer.write(((node or "") + "\n").encode())
' "${pin}" "$1" || die "cannot read $1 from ${pin}"
}

# A digest pins one image for good, whatever the registry later serves under its tag. The image holds one lock's toolchain, so a pin made
# for another lock than the checkout's names the wrong compiler.
reference() {
  local digest made lock repository
  refuse_overrides
  [[ -f ${pin} ]] || die "no pin at ${pin}"
  digest="$(value image.digest)"
  [[ -n ${digest} ]] || die "no toolchain image is pinned yet: publish it (toolchain.yml), then write its digest and the lock's sha256 into tools/ci/module-image.json"
  [[ ${digest} =~ ^sha256:[0-9a-f]{64}$ ]] || die "the pinned image's digest is not sha256:<64 hex digits>"
  made="$(value image.lock)"
  lock="$("${root}/tools/ci/toolchain.sh" digest)" || die "cannot hash the toolchain lock"
  [[ ${made} == "${lock}" ]] || die "the pinned image was made from another toolchain lock (${made:0:12}) than this checkout's (${lock:0:12}); pin the image of this lock"
  repository="$("${root}/tools/ci/toolchain.sh" get image.repository)" || die "cannot read image.repository from the toolchain lock"
  printf '%s@%s\n' "${repository}" "${digest}"
}

# Git Bash would rewrite the container's paths in docker's arguments (/sylo to a folder under C:), so docker alone runs without that, and
# takes a host path as Windows spells it.
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }
native_path() {
  if command -v cygpath >/dev/null; then cygpath -w -- "$1"; else printf '%s\n' "$1"; fi
}

sha256_of() {
  local line
  if command -v sha256sum >/dev/null; then line="$(sha256sum <"$1")"; else line="$(shasum -a 256 <"$1")"; fi
  printf '%s\n' "${line%% *}"
}

# Runs a script from stdin in the container. Arguments: the step's name, then the script's own.
inside() {
  local step="$1"
  shift
  docker exec --interactive --env "SYLO_MODULE_STEP=${step}" "${container}" bash -s -- "$@"
}

# A signer builds a commit that merged. The remote-tracking branches are this checkout's own copy of them, so this stops a mistake (a lane
# branch, a local commit), not someone who rewrites the checkout.
merged() {
  local branch
  for branch in origin/main origin/production; do
    if git -C "${root}" rev-parse --verify --quiet "${branch}^{commit}" >/dev/null && git -C "${root}" merge-base --is-ancestor "$1" "${branch}"; then return 0; fi
  done
  return 1
}

# The commit's files for the build, as a tar at $2: exactly the tracked files under INPUTS. `git archive` leaves out or rewrites what an
# attribute says (export-ignore, export-subst), and takes attributes from outside the commit too, from the checkout's own info/attributes and
# the user's attributes file: neither is read, and the list is held to the commit's tree, which catches an export-ignore the commit carries.
archive_inputs() {
  local commit="$1" tar="$2" extra listed tracked
  extra="$(git -C "${root}" rev-parse --git-path info/attributes)" || die "cannot find the checkout's info/attributes"
  [[ ${extra} == /* || ${extra} =~ ^[A-Za-z]: ]] || extra="${root}/${extra}"
  [[ ! -s ${extra} ]] || die "${extra} holds attributes, which would change what git archive copies; empty or remove it"
  git -C "${root}" -c core.attributesFile=/dev/null archive --format=tar "${commit}" -- "${INPUTS[@]}" >"${tar}" || die "git archive failed"
  listed="$(tar -tf - <"${tar}" | grep -v '/$' | LC_ALL=C sort)" || die "cannot list the archive"
  tracked="$(git -C "${root}" -c core.quotePath=false ls-tree -r --name-only "${commit}" -- "${INPUTS[@]}" | LC_ALL=C sort)" || die "git ls-tree failed"
  [[ -n ${tracked} && ${listed} == "${tracked}" ]] || die "the archive is not the commit's tracked files under ${INPUTS[*]} (an export-ignore attribute?); nothing was built"
}

build() {
  local out="" image="" pinned=1 unmerged=0 module=sylo_crypto name commit changed node_version node_sha said got networks
  while (($# > 0)); do
    case "$1" in
      --image)
        [[ -n ${2:-} ]] || die "--image takes a local image"
        [[ $2 != -* ]] || die "an image's name does not start with a dash: $2"
        image="$2"
        pinned=0
        shift 2
        ;;
      --key-page)
        module=sylo_crypto_key_page
        shift
        ;;
      --unmerged)
        unmerged=1
        shift
        ;;
      -*) die "no option named $1" ;;
      *)
        [[ -z ${out} ]] || die "one folder to write the module into"
        out="$1"
        shift
        ;;
    esac
  done
  [[ -n ${out} ]] || die "usage: module.sh build <out> [--key-page] [--unmerged] [--image <image>]"
  # The file the container builds, and the name it is written under here: another for a build in an image that is not the pinned one.
  name="${module}.wasm"
  if ((!pinned)); then name="${module}.UNPINNED.wasm"; fi
  refuse_overrides
  [[ -f ${pin} ]] || die "no pin at ${pin}"
  command -v docker >/dev/null || die "docker not found"
  command -v git >/dev/null || die "git not found"
  commit="$(git -C "${root}" rev-parse --verify 'HEAD^{commit}')" || die "${root} is not a git checkout"
  # The build takes the commit's files, so a change that isn't committed would be left out without a word.
  changed="$(git -C "${root}" status --porcelain -- "${INPUTS[@]}")" || die "git status failed"
  [[ -z ${changed} ]] || die "uncommitted changes under ${INPUTS[*]}; the module is built from the commit alone"
  if ((!unmerged)) && ! merged "${commit}"; then
    die "${commit} is on neither origin/main nor origin/production as this checkout has them: fetch, check out the merged commit, or pass --unmerged for a trial"
  fi
  node_version="$(value node.version)"
  [[ ${node_version} == "$(<"${root}/.nvmrc")" ]] || die "the pin's Node (${node_version}) is not the one .nvmrc names"
  node_sha="$(value node.sha256.linux-x64)"
  [[ ${node_sha} =~ ^[0-9a-f]{64}$ ]] || die "the pin's sha256 of Node is not 64 hex digits"
  if ((pinned)); then
    image="$(reference)"
    docker pull --quiet --platform "${PLATFORM}" "${image}" >&2 || die "cannot pull ${image}"
  else
    log "module: building in ${image}, which is not the pinned image: a check of it, not a build to sign"
  fi
  # Only an image this machine already holds: the pull above was by digest, and a local image's name is never looked up in a registry.
  docker image inspect "${image}" >/dev/null || die "this machine holds no image ${image}"
  work="$(mktemp -d)" || die "mktemp failed"
  archive_inputs "${commit}" "${work}/inputs.tar"
  mkdir -p -- "${out}"
  rm -f -- "${out}/${module}.wasm" "${out}/${module}.UNPINNED.wasm"

  container="$(docker create --pull=never --platform "${PLATFORM}" "${image}" sleep infinity)" || die "cannot create a container from ${image}"
  docker start "${container}" >/dev/null || die "cannot start the container"
  docker exec --interactive "${container}" bash -c "mkdir -p ${INSIDE} && tar -xf - -C ${INSIDE}" <"${work}/inputs.tar" ||
    die "cannot copy the commit's files into the container"

  # With the network: the image must already hold the lock's toolchain (verify installs nothing), Node for the allowlist and release-age
  # check, and the gates, which fetch the crates Cargo.lock pins and write the stamp the build requires.
  inside gates "${INSIDE}" "${node_version}" "${node_sha}" <<'GATES' || die "the crate gates did not pass in the image; nothing was compiled"
set -Eeuo pipefail
root="$1" version="$2" sha="$3"
readonly CURL_BOUNDS=(--connect-timeout 20 --max-time 600 --speed-limit 102400 --speed-time 30)
"${root}/tools/ci/toolchain.sh" verify
curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 5 --retry-all-errors "${CURL_BOUNDS[@]}" \
  --output /tmp/node.tar.xz "https://nodejs.org/dist/v${version}/node-v${version}-linux-x64.tar.xz"
printf '%s  /tmp/node.tar.xz\n' "${sha}" | sha256sum --check --strict --status || { echo "checksum mismatch: Node ${version}" >&2; exit 1; }
mkdir -p /opt/node && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 && rm -f /tmp/node.tar.xz
PATH="/opt/node/bin:${PATH}" "${root}/tools/ci/rust.sh" gates
GATES

  # Nothing of our graph has compiled yet. From here no build script, proc macro or compiler can reach the network.
  networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "${container}")" || die "cannot read the container's networks"
  for said in ${networks}; do
    docker network disconnect "${said}" "${container}" || die "cannot cut the container's network (${said}); nothing was compiled"
  done
  networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "${container}")" || die "cannot read the container's networks"
  [[ -z ${networks// /} ]] || die "the container still has a network (${networks}); nothing was compiled"

  # `wasm release`, as production's deploy job builds it: the release guard on the store, then the builds `wasm shipped` makes too, the Workers'
  # release module and the key page's; the one asked for is hashed and copied out.
  said="$(
    inside build "${INSIDE}" "${module}.wasm" <<'BUILD'
set -Eeuo pipefail
root="$1" file="$2"
"${root}/tools/ci/rust.sh" wasm release >&2
sha256sum <"${root}/crypto/wasm/dist/wasm/${file}"
BUILD
  )" || die "the module's build failed in the image"
  said="${said%% *}"
  [[ ${said} =~ ^[0-9a-f]{64}$ ]] || die "the build printed no sha256 of the module"
  docker cp "${container}:${INSIDE}/crypto/wasm/dist/wasm/${module}.wasm" "$(native_path "${out}/${name}")" >/dev/null ||
    die "cannot copy the module out of the container"
  got="$(sha256_of "${out}/${name}")" || die "cannot hash ${out}/${name}"
  if [[ ${got} != "${said}" ]]; then
    rm -f -- "${out}/${name}"
    die "the file copied out is not the module the container built (sha256 ${got}, built ${said})"
  fi
  log "module: ${out}/${name}"
  printf 'sha256 %s\ncommit %s, image %s\n' "${said}" "${commit}" "${image}"
  if ((!pinned)); then
    log "module: NOT THE PINNED BUILD. ${out}/${name} was built in the local image ${image}: compare its sha256 with the pinned build's, and never sign it."
  fi
}

main() {
  trap cleanup EXIT
  case "${1:-}" in
    reference)
      reference
      ;;
    build)
      shift
      build "$@"
      ;;
    *) die "usage: module.sh reference | build <out> [--key-page] [--unmerged] [--image <image>]" ;;
  esac
}

if [[ ${BASH_SOURCE[0]} == "${0}" ]]; then main "$@"; fi
