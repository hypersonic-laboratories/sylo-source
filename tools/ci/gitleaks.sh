#!/usr/bin/env bash
# Scans git history for secrets with a pinned gitleaks. Usage: tools/ci/gitleaks.sh
# With BASE_SHA and HEAD_SHA set (a pull request) it scans the PR's commits and, as one more commit, the net change its squash merge puts on
# main; otherwise the whole history. GITLEAKS_CONFIG_REF names the commit the config and ignore list come from, when that isn't the base.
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

readonly VERSION=8.30.1
tmpdir=""

log() { printf '%s\n' "$*" >&2; }
die() {
  log "error: $*"
  exit 1
}
cleanup() {
  local rc=$?
  if [[ -n ${tmpdir} ]]; then rm -rf -- "${tmpdir}"; fi
  exit "${rc}"
}

# Prints the release asset for this machine and its sha256, taken from the release's checksums file.
asset() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"
  case "${os}-${arch}" in
    Linux-x86_64) printf '%s %s\n' "gitleaks_${VERSION}_linux_x64.tar.gz" 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
    Darwin-arm64) printf '%s %s\n' "gitleaks_${VERSION}_darwin_arm64.tar.gz" b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
    MINGW*-x86_64 | MSYS*-x86_64) printf '%s %s\n' "gitleaks_${VERSION}_windows_x64.zip" d29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e ;;
    *) die "no pinned gitleaks for ${os} ${arch}" ;;
  esac
}

# Downloads the archive once into the cache, checks it against the pinned sha256 on every run, and unpacks the binary.
install() {
  local cache="$1" pinned name sha archive
  pinned="$(asset)"
  read -r name sha <<<"${pinned}"
  archive="${cache}/${name}"
  mkdir -p -- "${cache}"
  if [[ ! -f ${archive} ]]; then
    curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 8 --retry-all-errors "${CURL_BOUNDS[@]}" --output "${archive}" \
      -- "https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/${name}" || die "download failed: ${name}"
  fi
  if ! printf '%s  %s\n' "${sha}" "${archive}" | sha256sum --check --strict --status; then
    rm -f -- "${archive:?}"
    die "checksum mismatch: ${name}"
  fi
  case ${name} in
    *.tar.gz) tar -xzf "${archive}" -C "${tmpdir}" -- gitleaks ;;
    *.zip) unzip -q -o "${archive}" gitleaks.exe -d "${tmpdir}" ;;
    *) die "unknown archive type: ${name}" ;;
  esac
}

main() {
  local root base="HEAD" rules config range="HEAD" squash="" mb rc=0
  trap cleanup EXIT
  root="$(git rev-parse --show-toplevel)" || die "not in a git checkout"
  cd -- "${root}" || die "cannot enter ${root}"
  tmpdir="$(mktemp -d)" || die "mktemp failed"
  install "${RUNNER_TEMP:-${root}/node_modules/.cache}/gitleaks-${VERSION}"

  if [[ -n ${BASE_SHA:-} || -n ${HEAD_SHA:-} ]]; then
    [[ ${BASE_SHA:-} =~ ^[0-9a-f]{40}$ && ${HEAD_SHA:-} =~ ^[0-9a-f]{40}$ ]] || die "BASE_SHA and HEAD_SHA must both be commit SHAs"
    base="${BASE_SHA}"
    range="${BASE_SHA}..${HEAD_SHA}"
  fi

  # The config and ignore list come from the base commit, so a pull request can't weaken the scan that judges it. dev-gate.yml names main instead: its
  # base stays at the last green commit while dev is red, so an ignore line added since could never clear a finding that is already in dev's history.
  rules="$(git rev-parse --verify --quiet --end-of-options "${GITLEAKS_CONFIG_REF:-${base}}^{commit}")" || die "no commit to read the config from: ${GITLEAKS_CONFIG_REF:-${base}}"
  config="${tmpdir}/gitleaks.toml"
  if git cat-file -e "${rules}:.gitleaks.toml" 2>/dev/null; then
    git show --end-of-options "${rules}:.gitleaks.toml" >"${config}"
  else
    printf '[extend]\nuseDefault = true\n' >"${config}"
  fi
  # gitleaks always reads .gitleaksignore from the scanned checkout, so in CI that file is replaced by that same commit's.
  if [[ ${GITHUB_ACTIONS:-} == true ]]; then
    rm -f -- .gitleaksignore
    if git cat-file -e "${rules}:.gitleaksignore" 2>/dev/null; then git show --end-of-options "${rules}:.gitleaksignore" >.gitleaksignore; fi
  fi

  # git log -p prints no diff for a merge commit, so the commits of a pull request don't show what a "merge main into the branch" commit adds or
  # changes (a conflict resolution, a hand-edited file). main takes pull requests only as squash commits, one ordinary commit holding the branch's
  # net change, and that is what its full-history scan reads. So a pull request is also scanned as that commit: the branch's tree on top of its
  # merge base with main (not -m, which would read again everything main brought in, under new commit hashes no .gitleaksignore line names).
  if [[ ${range} != HEAD ]]; then
    mb="$(git merge-base "${BASE_SHA}" "${HEAD_SHA}")" || die "no merge base between ${BASE_SHA} and ${HEAD_SHA}"
    squash="$(
      export GIT_AUTHOR_NAME=ci GIT_AUTHOR_EMAIL=ci@localhost GIT_COMMITTER_NAME=ci GIT_COMMITTER_EMAIL=ci@localhost
      git commit-tree "${HEAD_SHA}^{tree}" -p "${mb}" -m pr-squash
    )" || die "cannot build the squash commit"
  fi

  # An explicit range, because gitleaks otherwise scans every branch the clone has.
  scan "${range}" "${config}" || rc=1
  if [[ -n ${squash} ]]; then scan "${mb}..${squash}" "${config}" || rc=1; fi
  return "${rc}"
}

# One gitleaks scan of a git log range.
scan() { "${tmpdir}/gitleaks" git --redact --verbose --no-banner --ignore-gitleaks-allow --exit-code 1 --log-opts="$1" --config "$2" .; }

if [[ ${BASH_SOURCE[0]} == "${0}" ]]; then main "$@"; fi
