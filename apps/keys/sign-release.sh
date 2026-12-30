#!/usr/bin/env bash
# Signs a release of the key page on the offline signing machine, a person at its terminal: the steps of SIGNING.md, "Signing a release", in
# one run. It builds the commit itself (the module in the pinned image, then the page), signs only what the committed signature does not
# already cover and only after the person typed the commit back, and leaves the two signed files as one commit on a new branch. It never
# pushes, never runs in CI, and never reads, copies or prints the release key: it hands the key's path to `cli.ts sign`. Usage:
#   apps/keys/sign-release.sh --env production|staging [--commit <sha>] [--api <origin>] [--same-as <folder>] [--key <file>]
#                             [--generation <n>] [--image-reviewed]
#   apps/keys/sign-release.sh --check --env production|staging [--commit <sha>] [--api <origin>]
#     --check           build and verify only, before a release is tagged: says whether the commit needs a new signature and which files
#                       differ, and exits 0 when none is needed and 1 when one is. It takes no key, asks nothing and signs nothing
#     --commit          the merged commit to sign, by its hex id, on origin/main or origin/production; origin/main's tip by default
#     --api             the origin the app's staging build uses: required for staging, refused for production, whose backend is the spec's
#     --same-as         another build of the commit, such as CI's artifact: `sign` refuses unless it is this build byte for byte
#     --key             the release key's file; by default ~/.config/sylo-app/keys-release/<env>-<generation>.key
#     --generation      the key's generation, for the default path; by default the one that signed the committed release
#     --image-reviewed  go on although the pinned toolchain image is not the one this machine last signed in, or it has no record of one
# It needs what tools/ci/module.sh needs (bash 4.4, Python 3.11, git, Docker), Node and pnpm, and a clean checkout. It exits 0 when it
# signed or found nothing to sign, and 2 on any refusal or failure, so that 1 is only ever --check's "a signature is needed".
# The image the last release was signed in is this machine's own record, never the repository's word, which a merged commit could forge:
# ~/.config/sylo-app/keys-release/<env>.image (mode 600, one line, <repository>@sha256:<digest>), beside sign's seq ledger. The script
# writes it only after it signed, verified and committed, so the first signature from a machine needs --image-reviewed once.
set -Eeuo pipefail
unset CDPATH

root=""
work=""
start=""
moved=0
wrote=0
committed=0
releases=""
branch=""
readonly MAIN=refs/remotes/origin/main
readonly PRODUCTION=refs/remotes/origin/production
readonly IMAGE='^[a-z0-9][a-z0-9._/:-]{0,254}@sha256:[0-9a-f]{64}$'

log() { printf '%s\n' "$*" >&2; }
die() {
  log "error: $*"
  exit 2
}

# Back to where the person was, whatever happened: the signed files that reached no commit are taken out of the checkout first.
cleanup() {
  local rc=$?
  trap - EXIT
  if ((wrote && !committed)); then
    git -C "${root}" reset --quiet -- "${releases}" || true
    git -C "${root}" checkout --quiet -- "${releases}" 2>/dev/null || rm -f -- "${root}/${releases}/manifest.json" "${root}/${releases}/manifest.sig"
  fi
  if ((moved)); then
    git -C "${root}" checkout --quiet "${start}" || log "error: could not return to ${start}: the checkout is still at the signed commit"
  fi
  if ((wrote && !committed)); then git -C "${root}" branch --quiet -D "${branch}" || true; fi
  if [[ -n ${work} ]]; then rm -rf -- "${work}"; fi
  exit "${rc}"
}

sha256_of() {
  local line
  if command -v sha256sum >/dev/null; then line="$(sha256sum <"$1")"; else line="$(shasum -a 256 <"$1")"; fi
  printf '%s\n' "${line%% *}"
}

# A string or whole number at a dotted path of the JSON on stdin; blank when it is not there or is null.
json_value() {
  python3 -I -c '
import json, sys
try:
    node = json.load(sys.stdin)
except ValueError:
    sys.exit(0)
for part in sys.argv[1].split("."):
    node = node.get(part) if isinstance(node, dict) else None
if isinstance(node, (str, int)) and not isinstance(node, bool):
    sys.stdout.buffer.write((str(node) + "\n").encode())
' "$1"
}

# Every file of the new build beside what the committed manifest names at its path, then the paths only that manifest names.
changes() {
  python3 -I -c '
import json, os, sys
sys.stdout.reconfigure(newline="\n")
signed = {}
if os.path.exists(sys.argv[1]):
    signed = {entry["path"]: entry["sha256"] for entry in json.load(open(sys.argv[1]))["files"]}
built = {entry["path"]: entry["sha256"] for entry in json.load(open(sys.argv[2]))["files"]}
for path, sha in sorted(built.items()):
    was = signed.pop(path, None)
    mark = "same   " if was == sha else "CHANGED" if was else "NEW    "
    print("  %s %s\n          signed %s\n          built  %s" % (mark, path, was or "(not in the signed release)", sha))
for path, sha in sorted(signed.items()):
    print("  GONE    %s\n          signed %s\n          built  (not in this build)" % (path, sha))
' "$1" "$2"
}

main() {
  local env="" commit="" api="" same_as="" key="" generation="" image_reviewed=0 check=0
  local signed reference last hint record known built module_sha built_line short typed base manifest_sha dist body
  local -a build_args sign_args
  [[ -z ${CI+set} && -z ${GITHUB_ACTIONS+set} ]] ||
    die "signing never runs in CI: the release key is held offline, on a machine CI cannot reach (apps/keys/SIGNING.md)"
  while (($# > 0)); do
    case "$1" in
      --env | --commit | --api | --same-as | --key | --generation)
        [[ -n ${2:-} && $2 != -* ]] || die "$1 takes a value"
        case "$1" in
          --env) env="$2" ;;
          --commit) commit="$2" ;;
          --api) api="$2" ;;
          --same-as) same_as="$2" ;;
          --key) key="$2" ;;
          --generation) generation="$2" ;;
        esac
        shift 2
        ;;
      --image-reviewed)
        image_reviewed=1
        shift
        ;;
      --check)
        check=1
        shift
        ;;
      *) die "no option named $1: see the usage at the top of apps/keys/sign-release.sh" ;;
    esac
  done
  [[ ${env} == production || ${env} == staging ]] || die "--env production|staging"
  if [[ ${env} == staging ]]; then
    [[ -n ${api} ]] || die "staging takes --api <the origin the app's staging build uses>"
  else
    [[ -z ${api} ]] || die "production takes no --api: its backend is the spec's own"
  fi
  if ((check)); then
    [[ -z ${key}${generation}${same_as} ]] || die "--check signs nothing: it takes no --key, --generation or --same-as"
  fi
  [[ -z ${generation} || ${generation} =~ ^[1-9][0-9]*$ ]] || die "--generation is a whole number from 1"
  [[ -z ${commit} || ${commit} =~ ^[0-9a-f]{7,40}$ ]] || die "--commit takes a commit's hex id, 7 to 40 characters, never a name"
  [[ -z ${same_as} || -d ${same_as} ]] || die "--same-as names no folder: ${same_as}"
  if [[ -n ${same_as} ]]; then same_as="$(cd -- "${same_as}" && pwd -P)"; fi

  root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)" || die "cannot find the repository's root"
  releases="apps/keys/releases/${env}"
  signed="${root}/${releases}"
  dist="${root}/apps/keys/dist"
  trap cleanup EXIT

  [[ -z "$(git -C "${root}" status --porcelain)" ]] || die "the checkout has changes or untracked files: sign from a clean checkout"
  start="$(git -C "${root}" symbolic-ref --quiet --short HEAD || git -C "${root}" rev-parse --verify 'HEAD^{commit}')" ||
    die "${root} is not a git checkout"
  git -C "${root}" fetch --quiet origin || die "cannot fetch origin"
  # The branches by their full names: a tag or a local branch called origin/main would answer to the short one first.
  commit="$(git -C "${root}" rev-parse --verify --quiet "${commit:-${MAIN}}^{commit}")" || die "no such commit: ${commit:-${MAIN}}"
  git -C "${root}" merge-base --is-ancestor "${commit}" "${MAIN}" 2>/dev/null ||
    git -C "${root}" merge-base --is-ancestor "${commit}" "${PRODUCTION}" 2>/dev/null ||
    die "${commit} is on neither origin/main nor origin/production: a release is signed from a merged commit"
  short="${commit:0:9}"
  branch="keys-release/${env}-${short}"
  if ((!check)) && git -C "${root}" show-ref --verify --quiet "refs/heads/${branch}"; then
    die "the branch ${branch} exists already: this commit was signed here before, or delete the branch"
  fi

  moved=1
  git -C "${root}" checkout --quiet --detach "${commit}" || die "cannot check out ${commit}"
  log "sign-release: ${env}, commit ${commit}"
  (cd -- "${root}" && pnpm install --frozen-lockfile) >&2 || die "pnpm install failed"

  # A changed digest is another compiler, and nothing in CI would notice a wrong one: the signer's look here is the second one. What the
  # pin is compared with is this machine's own record of the image it last signed in. The repository's history is only a hint: one merged
  # commit can change the pin and touch the last signature together, and would then vouch for itself.
  reference="$("${root}/tools/ci/module.sh" reference)" || die "no pinned toolchain image to build the module in"
  [[ ${reference} =~ ${IMAGE} ]] || die "module.sh named no image as <repository>@sha256:<digest>"
  log "sign-release: the module is built in ${reference}"
  record="${HOME:?}/.config/sylo-app/keys-release/${env}.image"
  known=""
  if [[ -e ${record} ]]; then
    IFS= read -r known <"${record}" || true
    if [[ ! ${known} =~ ${IMAGE} || "$(wc -l <"${record}")" -ne 1 ]]; then
      ((check)) || die "${record} is not a record of an image (one line, <repository>@sha256:<digest>): find out what changed it before signing"
      log "sign-release: ${record} is not a record of an image; signing will refuse until that is cleared up."
      known="${reference}"
    fi
  fi
  if [[ ${known} != "${reference}" ]]; then
    if [[ -n ${known} ]]; then
      log "sign-release: this machine last signed a ${env} release in ${known}, and this commit pins another image."
    else
      log "sign-release: this machine has no record of the image a ${env} release was signed in (${record}): it has signed none with this script."
      last="$(git -C "${root}" log -1 --format=%H "${commit}" -- "${releases}/manifest.sig")"
      hint=""
      if [[ -n ${last} ]]; then
        hint="$(git -C "${root}" show "${last}:tools/ci/module-image.json" 2>/dev/null | json_value image.digest)" || hint=""
      fi
      [[ ${hint} =~ ^sha256:[0-9a-f]{64}$ ]] || hint="no pinned image"
      log "sign-release: a hint only: the repository's history suggests the last signed ${env} release was built in ${hint}, which is not proof."
    fi
    if ((check)); then
      log "sign-release: another image is another compiler. A check signs nothing, so it goes on; signing will ask for --image-reviewed."
    else
      ((image_reviewed)) ||
        die "another image is another compiler: confirm the pin's change was reviewed, check the digest outside the repository, then pass --image-reviewed"
      log "sign-release: going on, as --image-reviewed says the image was checked"
    fi
  fi

  work="$(mktemp -d)" || die "mktemp failed"
  # The key page's module (sylo_crypto_key_page.wasm), which the Workers' release module is the same build of without a browser's chats' calls.
  built="$("${root}/tools/ci/module.sh" build "${work}/module" --key-page)" || die "the module's build failed; nothing was signed"
  # module.sh's two lines are the last it prints: the crate gates' own lines come before them on the same stream.
  module_sha="$(tail -n 2 <<<"${built}" | sed -n '1s/^sha256 \([0-9a-f]\{64\}\)$/\1/p')"
  built_line="$(tail -n 1 <<<"${built}")"
  [[ -n ${module_sha} && ${built_line} == "commit ${commit}, image ${reference}" ]] ||
    die "module.sh did not say it built ${commit} in ${reference}; nothing was signed"
  [[ "$(sha256_of "${work}/module/sylo_crypto_key_page.wasm")" == "${module_sha}" ]] ||
    die "the module on disk is not the one module.sh hashed; nothing was signed"

  build_args=(--env "${env}")
  if [[ ${env} == staging ]]; then build_args+=(--api "${api}"); fi
  (cd -- "${root}" && node apps/keys/build.mjs "${build_args[@]}" --wasm "${work}/module/sylo_crypto_key_page.wasm") >&2 || die "the key page's build failed"

  # The committed signature first: when it already covers this build there is nothing to sign, and no seq is spent.
  if [[ -f ${signed}/manifest.json && -f ${signed}/manifest.sig ]]; then
    cp -- "${signed}/manifest.json" "${signed}/manifest.sig" "${dist}/"
    if (cd -- "${root}" && node apps/keys/src/release/cli.ts verify --env "${env}" --dist "${dist}") >&2; then
      log "sign-release: no new signature is needed: the release committed under ${releases} is this commit's build. Nothing was signed."
      exit 0
    fi
    rm -f -- "${dist}/manifest.json" "${dist}/manifest.sig"
  fi

  log ""
  log "The committed ${env} release does not cover this build. Against ${releases}/manifest.json:"
  changes "${signed}/manifest.json" "${dist}/release.json" >&2 || die "cannot compare the build with the committed manifest"
  log "  module  sha256 ${module_sha}"
  log "  ${built_line}"
  log ""
  if ((check)); then
    log "sign-release: a new ${env} signature is needed before this commit's key page can be deployed: run this again without --check to sign it."
    exit 1
  fi
  [[ -t 0 ]] || die "nobody is at a terminal to confirm: nothing was signed"
  printf 'To sign this build, type the first 9 characters of the commit (%s): ' "${commit}" >&2
  read -r typed || typed=""
  [[ ${typed} == "${short}" ]] || die "that is not ${short}: nothing was signed"

  if [[ -z ${key} ]]; then
    if [[ -z ${generation} && -f ${signed}/manifest.sig ]]; then generation="$(json_value generation <"${signed}/manifest.sig")"; fi
    [[ ${generation} =~ ^[1-9][0-9]*$ ]] || die "no earlier ${env} release names a key generation: pass --generation <n> or --key <file>"
    key="${HOME:?}/.config/sylo-app/keys-release/${env}-${generation}.key"
  fi
  sign_args=(--env "${env}" --dist "${dist}" --key "${key}")
  if [[ -n ${same_as} ]]; then sign_args+=(--same-as "${same_as}"); fi
  (cd -- "${root}" && node apps/keys/src/release/cli.ts sign "${sign_args[@]}") >&2 || die "sign refused; nothing was committed"
  (cd -- "${root}" && node apps/keys/src/release/cli.ts verify --env "${env}" --dist "${dist}") >&2 ||
    die "the new signature does not verify; nothing was committed"
  manifest_sha="$(sha256_of "${dist}/manifest.json")"

  git -C "${root}" checkout --quiet -b "${branch}" || die "cannot make the branch ${branch}"
  wrote=1
  mkdir -p -- "${signed}"
  cp -- "${dist}/manifest.json" "${dist}/manifest.sig" "${signed}/"
  git -C "${root}" add -- "${releases}/manifest.json" "${releases}/manifest.sig"
  body="manifest.json and manifest.sig for ${env}, signed offline from the page built at ${commit}.
module sha256 ${module_sha}
${built_line}
manifest sha256 ${manifest_sha}"
  git -C "${root}" commit --quiet -m "Key page: the signed ${env} release of ${short}" -m "${body}" -- "${releases}/manifest.json" "${releases}/manifest.sig" ||
    die "cannot commit the signed release"
  committed=1
  # Only now, with the release signed, verified and committed: the image this machine vouches for from here on.
  if ! (umask 077 && mkdir -p -- "$(dirname -- "${record}")" && printf '%s\n' "${reference}" >"${record}.new" && mv -f -- "${record}.new" "${record}"); then
    log "sign-release: could not write ${record}: the release is signed, and the next one will ask for --image-reviewed."
  fi

  base=main
  if ! git -C "${root}" merge-base --is-ancestor "${commit}" "${MAIN}" 2>/dev/null; then base=production; fi
  log ""
  log "Signed. The release is one commit on the branch ${branch}; nothing was pushed. Next:"
  log "  git push origin ${branch}"
  log "  open a pull request from ${branch} into ${base}, or into the branch the release will be tagged on"
  log "The pull request quotes these lines:"
  log "  module sha256 ${module_sha}"
  log "  ${built_line}"
  log "  manifest sha256 ${manifest_sha}"
  log "A release tag goes on the commit that carries the signature. node_modules is now the signed commit's: install again on ${start}."
}

# On one line, so bash has read the whole file before the checkout can change it underneath.
main "$@"; exit
