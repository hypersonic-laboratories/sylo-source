#!/usr/bin/env bash
# A desktop release, signed for the updater and for people, and put where the link Worker serves it (apps/link/README.md, "Downloads";
# docs/ops/desktop-release.md, the runbook). The release workflow (.github/workflows/desktop-release.yml) runs it in its publish and promote jobs:
#
#   tools/ci/desktop-release.sh assemble <channel> <version> --out <folder> --dmg <file> --archive <file> [--exe <file>] [--appimage <file>]
#                                        [--deb <file>] [--home <folder>] [--windows-unsigned] [--dry-run]
#       The release, signed, as the bucket will hold it, under <folder> (tools/src/desktop-release.ts writes the layout). The updater's files
#       (the Mac's archive, Windows' setup, the AppImage) get a minisign signature bound to <version>, made with TAURI_SIGNING_PRIVATE_KEY and its
#       password TAURI_SIGNING_PRIVATE_KEY_PASSWORD, and every signature is checked against the key the channel's app trusts. The AppImage, the .deb
#       and SHA256SUMS get GPG's detached signature, made with the subkey in LINUX_GPG_SUBKEY (its passphrase LINUX_GPG_PASSPHRASE) of the key
#       LINUX_GPG_FINGERPRINT names, and checked against the key the repository publishes (apps/link/src/release-key.ts). Production needs both
#       keys, but GPG's only with a Linux file: without the AppImage and the .deb (the plan leaves Linux out of production's release for now) it
#       makes no GPG signature and asks for no key. Staging skips GPG, saying so, without one. With --dry-run a missing key is replaced by a
#       throwaway one made for this run, and said so.
#       --home names a folder of the packs `rust.sh desktop home-component` made of your Sylo's runtime: the Mac's two
#       (workerd-darwin-<arm64|x64>.gz), Windows' (workerd-windows-x64.gz), or all three. Each pack is signed the same way, bound to the
#       version src/home/pin.rs pins, and laid out under home/<that version>/ in its system's group, checked as a home checks it.
#       --windows-unsigned says --exe carries no Authenticode signature (WIN_SIGNING off): said as a workflow warning and in the run's
#       summary, and release.json says windowsSigned: false. The setup's minisign signature for the updater is made and checked all the same.
#   tools/ci/desktop-release.sh publish <channel> <folder> [--dry-run <dir>]
#       That folder into the channel's bucket: the release's files first, then, on staging, current.json and the feed, only when the version is
#       newer than the feed live. Production uploads the release's files alone, and never over a release already there; promote puts it live.
#       The runtime component goes up first, on either channel, each group only once: a group whose sums file (SHA256SUMS for the Mac's,
#       SHA256SUMS-windows for Windows') is there already is left as it is, as every app that pins its version downloads it.
#       With --dry-run the files go to <dir> instead, in the same order, and nothing touches the network.
#   tools/ci/desktop-release.sh promote production <version> [--from <dir> --dry-run <out> [--pubkey <key>]]
#       A production release already in the bucket made the one on offer: every file downloaded and checked (its sums, its manifest, each updater
#       signature against the production app's key, SHA256SUMS' GPG signature against the published key, which a release with a Linux file must
#       have and one without has none), then current.json and the feed written, in that order, and read back. With --from and --dry-run it
#       checks a release folder on disk instead (as publish --dry-run wrote it) and writes the two files to <out>; --pubkey then names the
#       updater key its signatures are checked against (a dry run's throwaway key).
#
# The bucket's key is DESKTOP_RELEASE_ACCESS_KEY_ID and DESKTOP_RELEASE_SECRET_ACCESS_KEY, for the channel's bucket alone (each channel's
# environment holds its own); its endpoint is DESKTOP_RELEASE_ENDPOINT. No key reaches a command line: curl reads the bucket's key on stdin, the
# Tauri CLI reads the updater's from its environment, and gpg reads the passphrase on stdin.
set -Eeuo pipefail
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)); then
  printf 'error: bash 4.4 or later required, found %s\n' "${BASH_VERSION}" >&2
  exit 1
fi
shopt -s inherit_errexit
unset CDPATH
# A transfer that stalls ends, and --retry tries it again: curl waits forever by default, and a CI job sat on one for 40 minutes.
readonly CURL_BOUNDS=(--connect-timeout 20 --max-time 600 --speed-limit 102400 --speed-time 30)

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly root
readonly CLI="${root}/apps/desktop/node_modules/@tauri-apps/cli/tauri.js"
readonly GENERATOR="${root}/tools/src/desktop-release.ts"
readonly EMPTY_SHA256=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
readonly STAGING_VERSION='^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})-staging\.(0|[1-9][0-9]{0,8})$'
readonly PRODUCTION_VERSION='^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$'
# The runtime component's packs, the Mac's two then Windows' (tools/src/desktop-release.ts lays out the groups), and every name its folder has.
readonly HOME_PACKS=(workerd-darwin-arm64.gz workerd-darwin-x64.gz workerd-windows-x64.gz)
readonly HOME_NAME='^(workerd-(darwin-arm64|darwin-x64|windows-x64)\.gz(\.sig)?|SHA256SUMS(-windows)?)$'
work=""
gnupg=""
cleanup() {
  if [[ -n ${gnupg} ]]; then
    GNUPGHOME="${gnupg}" gpgconf --kill gpg-agent >/dev/null 2>&1 || true
    rm -rf -- "${gnupg}"
  fi
  [[ -z ${work} ]] || rm -rf -- "${work}"
}
trap cleanup EXIT

die() {
  printf '::error::desktop-release: %s\n' "$*" >&2
  exit 1
}
log() { printf '%s\n' "$*" >&2; }
notice() { printf '::notice::%s\n' "$*" >&2; }
# A workflow warning, and a line of the run's summary when the run has one.
warning() {
  printf '::warning::%s\n' "$*" >&2
  [[ -z ${GITHUB_STEP_SUMMARY:-} ]] || printf '> [!WARNING]\n> %s\n\n' "$*" >>"${GITHUB_STEP_SUMMARY}"
}

sha256_of() {
  local line
  if command -v sha256sum >/dev/null; then
    line="$(sha256sum <"$1")"
  else
    line="$(shasum -a 256 <"$1")"
  fi
  printf '%s' "${line%% *}"
}

# Each channel's bucket and the link Worker's origin that serves it (apps/link/wrangler.jsonc, docs/ops/cloudflare.md).
bucket_of() {
  case $1 in
    staging) printf 'sylo-desktop-staging' ;;
    production) printf 'sylo-desktop' ;;
  esac
}
base_of() {
  case $1 in
    staging) printf 'https://link.staging.sylo.im' ;;
    production) printf 'https://sylo.im' ;;
  esac
}

channel_version() {
  local channel="$1" version="$2"
  case ${channel} in
    staging) [[ ${version} =~ ${STAGING_VERSION} ]] || die "'${version}' isn't a staging version (X.Y.Z-staging.N)" ;;
    production) [[ ${version} =~ ${PRODUCTION_VERSION} ]] || die "'${version}' isn't a production version (X.Y.Z)" ;;
    *) die "no channel named '${channel}': staging or production" ;;
  esac
}

# --- the bucket -------------------------------------------------------------------------------------------------------------------------

need_bucket() {
  [[ ${DESKTOP_RELEASE_ENDPOINT:-} == https://* && -n ${DESKTOP_RELEASE_ACCESS_KEY_ID:-} && -n ${DESKTOP_RELEASE_SECRET_ACCESS_KEY:-} ]] ||
    die "the bucket needs DESKTOP_RELEASE_ENDPOINT and its key in DESKTOP_RELEASE_ACCESS_KEY_ID and DESKTOP_RELEASE_SECRET_ACCESS_KEY (the channel's environment)"
}

# The bucket's key reaches curl on stdin, never on its command line, where another process could read it.
curl_config() {
  local user="${DESKTOP_RELEASE_ACCESS_KEY_ID}:${DESKTOP_RELEASE_SECRET_ACCESS_KEY}"
  user="${user//\\/\\\\}"
  printf 'user = "%s"\naws-sigv4 = "aws:amz:auto:s3"\n' "${user//\"/\\\"}"
}

object_url() {
  printf '%s/%s/%s' "${DESKTOP_RELEASE_ENDPOINT%/}" "$1" "$2"
}

content_type() {
  case $1 in
    *.json) printf 'application/json' ;;
    *.dmg) printf 'application/x-apple-diskimage' ;;
    *.tar.gz | *.gz) printf 'application/gzip' ;;
    *.exe) printf 'application/vnd.microsoft.portable-executable' ;;
    *.AppImage) printf 'application/vnd.appimage' ;;
    *.deb) printf 'application/vnd.debian.binary-package' ;;
    *.asc) printf 'application/pgp-signature' ;;
    *) printf 'text/plain; charset=utf-8' ;;
  esac
}

# Reads <key> of <bucket> into <file>: prints the HTTP status, 200 or 404; anything else stops the run.
fetch() {
  local bucket="$1" key="$2" out="$3" status
  status="$(curl_config | curl --config - --silent --show-error --retry 3 "${CURL_BOUNDS[@]}" --output "${out}" --write-out '%{http_code}' \
    -H "x-amz-content-sha256: ${EMPTY_SHA256}" -- "$(object_url "${bucket}" "${key}")")" || die "couldn't read ${key} from ${bucket}"
  case ${status} in
    200) printf '200' ;;
    404)
      rm -f -- "${out}"
      printf '404'
      ;;
    *) die "${bucket} answered HTTP ${status} to ${key}" ;;
  esac
}

upload() {
  local bucket="$1" key="$2" file="$3"
  curl_config | curl --config - --fail --silent --show-error --retry 3 "${CURL_BOUNDS[@]}" -H "x-amz-content-sha256: $(sha256_of "${file}")" \
    -H "content-type: $(content_type "${key}")" -T "${file}" -- "$(object_url "${bucket}" "${key}")" || die "couldn't upload ${key} to ${bucket}"
  log "uploaded ${key}"
}

# What is in the bucket now is what was uploaded.
read_back() {
  local bucket="$1" key="$2" file="$3"
  [[ $(fetch "${bucket}" "${key}" "${work}/back") == 200 ]] || die "${key} isn't in ${bucket} after its upload"
  [[ $(sha256_of "${work}/back") == "$(sha256_of "${file}")" ]] || die "${key} in ${bucket} isn't the file uploaded"
  rm -f -- "${work}/back"
}

# --- the keys ---------------------------------------------------------------------------------------------------------------------------

need_cli() {
  [[ -f ${CLI} ]] || die "the Tauri CLI isn't installed: pnpm install --frozen-lockfile --filter @sylo/desktop"
}

# The updater's key, or with --dry-run a throwaway one made here when the environment has none. Sets `pubkey`, the public key its signatures
# are checked against: the one the channel's app trusts, or the throwaway's own.
pubkey=""
updater_key() {
  local channel="$1" dry="$2" password
  if [[ -n ${TAURI_SIGNING_PRIVATE_KEY:-} ]]; then
    [[ -n ${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-} ]] || die "TAURI_SIGNING_PRIVATE_KEY comes with its password in TAURI_SIGNING_PRIVATE_KEY_PASSWORD"
    pubkey="$(node "${GENERATOR}" pubkey "${channel}")" || die "the ${channel} app's updater key can't be read"
    return
  fi
  ((dry)) || die "signing the ${channel} release needs the updater's key in TAURI_SIGNING_PRIVATE_KEY (the channel's environment)"
  need_cli
  password="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
  node "${CLI}" signer generate --ci --password "${password}" --write-keys "${work}/throwaway-updater.key" >/dev/null 2>&1 ||
    die "the Tauri CLI couldn't make a throwaway updater key"
  notice "dry run: the updater's files are signed with a throwaway key made for this run, not the ${channel} channel's"
  TAURI_SIGNING_PRIVATE_KEY="$(cat -- "${work}/throwaway-updater.key")"
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${password}"
  export TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
  pubkey="$(cat -- "${work}/throwaway-updater.key.pub")"
}

# <file>.sig: its minisign signature, bound to <version>, which the app checks (`requireSignedVersion`), so the feed can't pair a newer number
# with an older file.
minisign() {
  local file="$1" version="$2"
  need_cli
  rm -f -- "${file}.sig"
  # The CLI reads the key and its password from the environment, so neither is on a command line.
  node "${CLI}" signer sign --app-version "${version}" "${file}" >/dev/null || die "the Tauri CLI couldn't sign ${file##*/}"
  [[ -s ${file}.sig ]] || die "${file##*/}'s signature wasn't written"
  log "signed ${file##*/} for the updater, bound to ${version}"
}

# GPG in a home of this run's own, outside TMPDIR (macOS's is too long for gpg-agent's socket), removed when the run ends.
gpg_home() {
  gnupg="$(mktemp -d /tmp/sylo-gpg.XXXXXX)" || die "cannot make a home for gpg"
  chmod 700 -- "${gnupg}"
}

# The key GPG signs with: the subkey from the environment, or with --dry-run a throwaway one made here. Sets `fingerprint`, the key to sign
# as, or leaves it empty when the release goes without GPG (staging without a key).
fingerprint=""
gpg_key() {
  local channel="$1" dry="$2" found
  command -v gpg >/dev/null || die "gpg isn't installed"
  if [[ -n ${LINUX_GPG_SUBKEY:-} ]]; then
    [[ ${LINUX_GPG_FINGERPRINT:-} =~ ^[0-9A-F]{40}$ ]] || die "LINUX_GPG_SUBKEY comes with its key's fingerprint in LINUX_GPG_FINGERPRINT: 40 upper-case hex digits"
    gpg_home
    printf '%s\n' "${LINUX_GPG_SUBKEY}" | GNUPGHOME="${gnupg}" gpg --batch --quiet --import 2>/dev/null || die "LINUX_GPG_SUBKEY isn't a key gpg can import"
    found="$(GNUPGHOME="${gnupg}" gpg --batch --with-colons --list-secret-keys "${LINUX_GPG_FINGERPRINT}" 2>/dev/null | sed -n 's/^fpr:*\([0-9A-F]*\):*$/\1/p' | head -n 1)"
    [[ ${found} == "${LINUX_GPG_FINGERPRINT}" ]] || die "LINUX_GPG_SUBKEY holds no secret key of ${LINUX_GPG_FINGERPRINT}"
    fingerprint="${LINUX_GPG_FINGERPRINT}"
    return
  fi
  if ((dry)); then
    gpg_home
    GNUPGHOME="${gnupg}" gpg --batch --quiet --passphrase '' --quick-gen-key 'Sylo dry run (throwaway) <dry-run@invalid>' ed25519 sign 1d 2>/dev/null ||
      die "gpg couldn't make a throwaway key"
    notice "dry run: the Linux files and SHA256SUMS are signed with a throwaway GPG key made for this run, not the release key"
    fingerprint="$(GNUPGHOME="${gnupg}" gpg --batch --with-colons --list-secret-keys 2>/dev/null | sed -n 's/^fpr:*\([0-9A-F]*\):*$/\1/p' | head -n 1)"
    [[ -n ${fingerprint} ]] || die "gpg made no throwaway key"
    return
  fi
  [[ ${channel} == staging ]] || die "a production release is GPG-signed: LINUX_GPG_SUBKEY, LINUX_GPG_PASSPHRASE and LINUX_GPG_FINGERPRINT (the desktop-production environment)"
  notice "staging has no GPG key (LINUX_GPG_SUBKEY): the Linux files and SHA256SUMS go without GPG's signature"
}

# <file>.asc: GPG's armored detached signature, as <fingerprint>, the passphrase on stdin; then checked.
gpg_sign() {
  local file="$1" fingerprint="$2"
  rm -f -- "${file}.asc"
  printf '%s' "${LINUX_GPG_PASSPHRASE:-}" | GNUPGHOME="${gnupg}" gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 0 \
    --local-user "${fingerprint}" --armor --detach-sign --output "${file}.asc" -- "${file}" 2>/dev/null || die "gpg couldn't sign ${file##*/}"
  GNUPGHOME="${gnupg}" gpg --batch --quiet --verify -- "${file}.asc" "${file}" 2>/dev/null || die "${file##*/}.asc doesn't verify"
  log "signed ${file##*/} with GPG"
}

# Each .asc checked against the key the repository publishes (served at /download/keys/sylo-release.asc), when one is committed: whoever holds
# LINUX_GPG_SUBKEY must hold a subkey of it. Production needs it; a dry run's throwaway key isn't it, so a dry run skips this.
published_key_verifies() {
  local channel="$1" dry="$2" home key file
  shift 2
  ((dry)) && { log "dry run: the GPG signatures aren't checked against the published key"; return; }
  key="$(node "${GENERATOR}" release-key)" || die "the published release key can't be read"
  if [[ -z ${key} ]]; then
    [[ ${channel} == staging ]] || die "production's GPG signatures are checked against the published key: commit it in apps/link/src/release-key.ts first"
    notice "the repository publishes no release key yet (apps/link/src/release-key.ts): the GPG signatures are checked only against the signing key"
    return
  fi
  home="$(mktemp -d /tmp/sylo-gpgpub.XXXXXX)" || die "cannot make a home for gpg"
  printf '%s\n' "${key}" | GNUPGHOME="${home}" gpg --batch --quiet --import 2>/dev/null || { rm -rf -- "${home}"; die "the published release key doesn't import"; }
  for file in "$@"; do
    if ! GNUPGHOME="${home}" gpg --batch --quiet --verify -- "${file}.asc" "${file}" 2>/dev/null; then
      GNUPGHOME="${home}" gpgconf --kill gpg-agent >/dev/null 2>&1 || true
      rm -rf -- "${home}"
      die "${file##*/}.asc isn't signed by the published release key (apps/link/src/release-key.ts)"
    fi
  done
  GNUPGHOME="${home}" gpgconf --kill gpg-agent >/dev/null 2>&1 || true
  rm -rf -- "${home}"
  log "every GPG signature holds against the published release key"
}

# --- assemble ---------------------------------------------------------------------------------------------------------------------------

assemble() {
  local channel="$1" version="$2" out="" dry=0 dmg="" archive="" exe="" appimage="" deb="" home="" home_version="" folder name pack macs=0 bare=0
  local -a more=() linux=()
  shift 2
  channel_version "${channel}" "${version}"
  while (($#)); do
    case $1 in
      --out | --dmg | --archive | --exe | --appimage | --deb | --home)
        [[ $# -ge 2 && -n $2 ]] || die "$1 needs a value"
        case $1 in
          --home) home="$2" ;;
          --out) out="$2" ;;
          --dmg) dmg="$2" ;;
          --archive) archive="$2" ;;
          --exe) exe="$2" ;;
          --appimage) appimage="$2" ;;
          --deb) deb="$2" ;;
        esac
        shift 2
        ;;
      --dry-run)
        dry=1
        shift
        ;;
      --windows-unsigned)
        bare=1
        shift
        ;;
      *) die "assemble takes --out, --dmg, --archive, --exe, --appimage, --deb, --home, --windows-unsigned and --dry-run, not '$1'" ;;
    esac
  done
  [[ -n ${out} && -n ${dmg} && -n ${archive} ]] || die "assemble needs --out, --dmg and --archive"
  [[ ! -e ${out} ]] || die "${out} exists: assemble writes a folder of its own"
  ((!bare)) || [[ -n ${exe} ]] || die "--windows-unsigned says --exe is unsigned, and there is no --exe"
  for name in "${dmg}" "${archive}" ${exe:+"${exe}"} ${appimage:+"${appimage}"} ${deb:+"${deb}"}; do
    [[ -f ${name} && -s ${name} ]] || die "no file at ${name}"
  done
  work="$(mktemp -d)"
  # The files are copied first, so the signatures land beside copies and nothing a build made is changed.
  mkdir -p -- "${work}/in"
  cp -- "${dmg}" "${work}/in/release.dmg" && cp -- "${archive}" "${work}/in/release.app.tar.gz" || die "cannot copy the Mac's files"
  dmg="${work}/in/release.dmg"
  archive="${work}/in/release.app.tar.gz"
  if [[ -n ${exe} ]]; then cp -- "${exe}" "${work}/in/release-setup.exe" || die "cannot copy ${exe}"; exe="${work}/in/release-setup.exe"; fi
  if [[ -n ${appimage} ]]; then cp -- "${appimage}" "${work}/in/release.AppImage" || die "cannot copy ${appimage}"; appimage="${work}/in/release.AppImage"; fi
  if [[ -n ${deb} ]]; then cp -- "${deb}" "${work}/in/release.deb" || die "cannot copy ${deb}"; deb="${work}/in/release.deb"; fi
  if [[ -n ${home} ]]; then
    [[ -d ${home} ]] || die "no folder of the runtime component's packs at ${home}"
    # Each group whole or not at all: the Mac's two packs together, Windows' alone; at least one group.
    for pack in workerd-darwin-arm64.gz workerd-darwin-x64.gz; do [[ ! -e ${home}/${pack} ]] || macs=$((macs + 1)); done
    ((macs != 1)) || die "${home} holds one Mac's pack without the other's: the Mac's group is workerd-darwin-arm64.gz and workerd-darwin-x64.gz together"
    ((macs == 2)) || [[ -e ${home}/workerd-windows-x64.gz ]] ||
      die "no pack of the runtime component in ${home}: workerd-darwin-arm64.gz and workerd-darwin-x64.gz, workerd-windows-x64.gz, or all three"
    home_version="$(node "${GENERATOR}" home-version)" || die "the runtime component's pin (src/home/pin.rs) doesn't hold against the lockfile"
    mkdir -p -- "${work}/in/home"
    for pack in "${HOME_PACKS[@]}"; do
      [[ -e ${home}/${pack} ]] || continue
      [[ -f ${home}/${pack} && -s ${home}/${pack} ]] || die "${home}/${pack} isn't a pack: an empty file, or not a file"
      cp -- "${home}/${pack}" "${work}/in/home/" || die "cannot copy ${pack}"
    done
    home="${work}/in/home"
  fi

  updater_key "${channel}" "${dry}"
  minisign "${archive}" "${version}"
  [[ -z ${exe} ]] || minisign "${exe}" "${version}"
  [[ -z ${appimage} ]] || minisign "${appimage}" "${version}"
  if [[ -n ${home} ]]; then
    for pack in "${HOME_PACKS[@]}"; do
      [[ ! -f ${home}/${pack} ]] || minisign "${home}/${pack}" "${home_version}"
    done
  fi

  # GPG's signatures are for the Linux files and the sums a person checks them by: production's release without Linux carries none, and its
  # key is never read. Staging signs as it always has, whatever its files.
  if [[ ${channel} == staging || -n ${appimage} || -n ${deb} ]]; then
    gpg_key "${channel}" "${dry}"
  else
    log "production's release ${version} has no Linux file: it carries no GPG signature, and no GPG key is read"
  fi
  if [[ -n ${fingerprint} ]]; then
    [[ -z ${appimage} ]] || { gpg_sign "${appimage}" "${fingerprint}"; linux+=("${appimage}"); }
    [[ -z ${deb} ]] || { gpg_sign "${deb}" "${fingerprint}"; linux+=("${deb}"); }
  fi

  [[ -z ${exe} ]] || more+=(--exe "${exe}")
  ((!bare)) || more+=(--windows-unsigned)
  [[ -z ${appimage} ]] || more+=(--appimage "${appimage}")
  [[ -z ${deb} ]] || more+=(--deb "${deb}")
  [[ -z ${home} ]] || more+=(--home "${home}")
  node "${GENERATOR}" assemble --version "${version}" --base "$(base_of "${channel}")" --dmg "${dmg}" --archive "${archive}" \
    ${more[@]+"${more[@]}"} --out "${out}" || die "couldn't assemble the release"
  folder="${out}/desktop/releases/${version}"
  if [[ -n ${fingerprint} ]]; then
    gpg_sign "${folder}/SHA256SUMS" "${fingerprint}"
    node "${GENERATOR}" sign-sums --out "${out}" --version "${version}" || die "couldn't add SHA256SUMS.asc to the release"
    published_key_verifies "${channel}" "${dry}" ${linux[@]+"${linux[@]}"} "${folder}/SHA256SUMS"
  fi
  local -a signed=()
  [[ ${channel} != production ]] || signed=(--signed-sums)
  node "${GENERATOR}" verify --version "${version}" --from "${out}" --pubkey "${pubkey}" ${signed[@]+"${signed[@]}"} ||
    die "the assembled release doesn't hold"
  if [[ -n ${home} ]]; then
    node "${GENERATOR}" verify-home --from "${out}" --pubkey "${pubkey}" || die "the runtime component doesn't hold as a home checks it"
    log "the runtime component ${home_version} is laid out under home/${home_version}/ and holds as a home checks it"
  fi
  if ((bare)); then
    warning "Windows' setup in ${channel}'s release ${version} is NOT signed: it carries no Authenticode signature, and Windows shows its own" \
      "warning when a person runs it. release.json says windowsSigned: false"
  fi
  # A dry run keeps the throwaway updater key's public half beside the layout, so its promote can check the signatures; it is never uploaded.
  if ((dry)); then printf '%s\n' "${pubkey}" >"${out}/DRY_RUN_UPDATER_KEY.pub"; fi
  log "release ${version} for ${channel} assembled in ${out}: $(wc -l <"${out}/UPLOAD_ORDER" | tr -d ' ') files, then $(wc -l <"${out}/PROMOTE_ORDER" | tr -d ' ') to promote it"
}

# --- publish ----------------------------------------------------------------------------------------------------------------------------

# The keys of an order file, each one under the folder and of the one release; prints them, one a line.
order_keys() {
  local folder="$1" list="$2" version="$3" key
  [[ -f ${folder}/${list} ]] || die "${folder} has no ${list}: assemble writes it"
  while IFS= read -r key; do
    [[ -n ${key} ]] || continue
    case ${key} in
      "desktop/releases/${version}/"* | desktop/current.json | desktop/latest.json) ;;
      *) die "${list} names ${key}, which isn't release ${version}'s" ;;
    esac
    [[ ${key} != *..* && -f ${folder}/${key} ]] || die "${list} names ${key}, which ${folder} doesn't hold"
    printf '%s\n' "${key}"
  done <"${folder}/${list}"
}

release_version() {
  local folder="$1" first version
  first="$(head -n 1 -- "${folder}/UPLOAD_ORDER" 2>/dev/null)" || die "${folder} has no UPLOAD_ORDER: assemble writes it"
  version="${first#desktop/releases/}"
  version="${version%%/*}"
  printf '%s' "${version}"
}

# The runtime component's keys (HOME_ORDER), when the release has it: each a name of home/<its version>/, of one version, and in the folder;
# the last a group's sums file, as each group's goes up last. Prints them.
home_keys() {
  local folder="$1" key version="" last=""
  [[ -f ${folder}/HOME_ORDER ]] || return 0
  while IFS= read -r key; do
    [[ -n ${key} ]] || continue
    [[ -n ${version} ]] || { version="${key#home/}"; version="${version%%/*}"; }
    [[ ${version} =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && ${key} == "home/${version}/"* && ${key#"home/${version}/"} =~ ${HOME_NAME} && -f ${folder}/${key} ]] ||
      die "HOME_ORDER names ${key}, which isn't one runtime component's file in ${folder}"
    last="${key}"
    printf '%s\n' "${key}"
  done <"${folder}/HOME_ORDER"
  [[ -z ${last} || ${last##*/} == SHA256SUMS* ]] || die "HOME_ORDER ends with ${last}, not a group's sums file"
}

# Which of the component's groups a sums file ends, as the log names it.
home_group() {
  case ${1##*/} in
    SHA256SUMS) printf "the Mac's" ;;
    SHA256SUMS-windows) printf "Windows'" ;;
  esac
}

# The runtime component into the bucket, each group once: its files in order, its sums file last, then that read back. A group whose sums
# file is there is whole, and every app that pins its version may be downloading it, so it is left as it is. Every group's sums file is read
# first, so a bucket that fails a read stops the run before anything goes up.
publish_home() {
  local bucket="$1" folder="$2" key each status from
  local -A whole=()
  local -a group=()
  shift 2
  for key in "$@"; do
    [[ ${key##*/} == SHA256SUMS* ]] || continue
    # An assignment, so a bucket that fails the read stops the run instead of reading as no group.
    status="$(fetch "${bucket}" "${key}" "${work}/home-sums")"
    [[ ${status} != 200 ]] || whole["${key}"]=1
  done
  for key in "$@"; do
    group+=("${key}")
    [[ ${key##*/} == SHA256SUMS* ]] || continue
    from="${key%/*}/"
    if [[ -n ${whole[${key}]:-} ]]; then
      log "$(home_group "${key}") runtime component under ${from} is in ${bucket} already, and is left as it is:" \
        "it is published once, for every app that pins it"
    else
      for each in "${group[@]}"; do upload "${bucket}" "${each}" "${folder}/${each}"; done
      read_back "${bucket}" "${key}" "${folder}/${key}"
      log "published $(home_group "${key}") runtime component under ${from}"
    fi
    group=()
  done
}

publish() {
  local channel="$1" folder="$2" dry="" version bucket live key status
  local -a release=() promote=() home=()
  shift 2
  case ${1:-} in
    --dry-run)
      [[ $# == 2 && -n $2 ]] || die "--dry-run needs the folder to write to"
      dry="$2"
      ;;
    "") ;;
    *) die "publish takes --dry-run <dir> after the folder, not '$1'" ;;
  esac
  [[ -d ${folder} ]] || die "no release folder at ${folder}"
  version="$(release_version "${folder}")"
  channel_version "${channel}" "${version}"
  mapfile -t release < <(order_keys "${folder}" UPLOAD_ORDER "${version}")
  mapfile -t promote < <(order_keys "${folder}" PROMOTE_ORDER "${version}")
  # Checked here first, where a refusal stops the run; the process substitution below only reads them.
  home_keys "${folder}" >/dev/null
  mapfile -t home < <(home_keys "${folder}")
  ((${#release[@]} > 0)) || die "UPLOAD_ORDER is empty"
  # Production's release goes live only by promote, a run of its own.
  [[ ${channel} == staging ]] || promote=()
  if [[ -n ${dry} ]]; then
    [[ ! -e ${dry} ]] || die "${dry} exists: a dry run writes a folder of its own"
    mkdir -p -- "${dry}"
    for key in ${home[@]+"${home[@]}"} "${release[@]}" ${promote[@]+"${promote[@]}"}; do
      mkdir -p -- "$(dirname -- "${dry}/${key}")" && cp -- "${folder}/${key}" "${dry}/${key}" || die "cannot copy ${key}"
      printf '%s\n' "${key}" >>"${dry}/.order"
    done
    log "dry run: release ${version} written to ${dry} as $(bucket_of "${channel}") would hold it; nothing was published"
    return
  fi
  need_bucket
  bucket="$(bucket_of "${channel}")"
  work="$(mktemp -d)"
  if [[ ${channel} == staging ]]; then
    # The feed now live, if there is one: a run older than it (a re-run of an earlier push) publishes nothing.
    live="${work}/live.json"
    # An assignment, so a bucket that fails the read stops the run instead of reading as no feed.
    status="$(fetch "${bucket}" desktop/latest.json "${live}")"
    [[ ${status} == 200 ]] || live="${work}/none"
    if ! node "${GENERATOR}" newer "${version}" "${live}"; then
      log "${version} is not newer than the feed live: nothing published"
      return 0
    fi
  else
    # A production release never changes once it is up: people check its files against their sums, and the page links them for a year.
    [[ $(fetch "${bucket}" "desktop/releases/${version}/release.json" "${work}/existing.json") == 404 ]] ||
      die "release ${version} is in ${bucket} already, and a production release never changes: tag the next version for a new one"
  fi
  # The runtime component first, which the release's app downloads; then the release's files, current.json and the feed last: the feed
  # names files that are all there by then.
  publish_home "${bucket}" "${folder}" ${home[@]+"${home[@]}"}
  for key in "${release[@]}"; do upload "${bucket}" "${key}" "${folder}/${key}"; done
  for key in "desktop/releases/${version}/release.json" "desktop/releases/${version}/SHA256SUMS"; do read_back "${bucket}" "${key}" "${folder}/${key}"; done
  for key in ${promote[@]+"${promote[@]}"}; do upload "${bucket}" "${key}" "${folder}/${key}"; done
  for key in ${promote[@]+"${promote[@]}"}; do read_back "${bucket}" "${key}" "${folder}/${key}"; done
  if [[ ${channel} == staging ]]; then
    log "published ${version} to the staging channel"
  else
    log "published ${version}'s files to ${bucket}; nothing is on offer until promote: Actions -> desktop-release -> channel production, promote ${version}"
  fi
}

# --- promote ----------------------------------------------------------------------------------------------------------------------------

promote() {
  local channel="$1" version="$2" from="" dry="" bucket key name status folder live sums
  shift 2
  [[ ${channel} == production ]] || die "promote is production's: staging promotes each release it publishes"
  channel_version "${channel}" "${version}"
  while (($#)); do
    case $1 in
      --from | --dry-run | --pubkey)
        [[ $# -ge 2 && -n $2 ]] || die "$1 needs a value"
        case $1 in
          --from) from="$2" ;;
          --dry-run) dry="$2" ;;
          --pubkey) pubkey="$2" ;;
        esac
        shift 2
        ;;
      *) die "promote takes --from, --dry-run and --pubkey, not '$1'" ;;
    esac
  done
  [[ -z ${from} && -z ${dry} || -n ${from} && -n ${dry} ]] || die "--from and --dry-run come together: a dry run checks a folder on disk and writes to another"
  [[ -z ${pubkey} || -n ${dry} ]] || die "--pubkey is for a dry run: a real promote checks the signatures against the key the production app trusts"
  work="$(mktemp -d)"
  [[ -n ${pubkey} ]] || pubkey="$(node "${GENERATOR}" pubkey production)" || die "the production app's updater key can't be read"
  if [[ -n ${dry} ]]; then
    [[ ! -e ${dry} ]] || die "${dry} exists: a dry run writes a folder of its own"
    folder="${from}"
  else
    need_bucket
    bucket="$(bucket_of "${channel}")"
    folder="${work}/from"
    mkdir -p -- "${folder}/desktop/releases/${version}"
    [[ $(fetch "${bucket}" "desktop/releases/${version}/release.json" "${folder}/desktop/releases/${version}/release.json") == 200 ]] ||
      die "release ${version} isn't in ${bucket}: publish it first (a production run of desktop-release from its tag)"
    [[ $(fetch "${bucket}" "desktop/releases/${version}/SHA256SUMS" "${folder}/desktop/releases/${version}/SHA256SUMS") == 200 ]] ||
      die "release ${version} has no SHA256SUMS in ${bucket}"
    # GPG's signature over the sums, when there is one: a release without a Linux file has none, and verify refuses one with a Linux file
    # that lacks it. An assignment, so a bucket that fails the read stops the run instead of reading as no signature.
    status="$(fetch "${bucket}" "desktop/releases/${version}/SHA256SUMS.asc" "${folder}/desktop/releases/${version}/SHA256SUMS.asc")"
    sums="${folder}/desktop/releases/${version}/SHA256SUMS"
    # Every file the sums name, downloaded, so each is checked as it is served, not as the run that published it saw it.
    while IFS= read -r name; do
      name="${name#*  }"
      [[ ${name} =~ ^[A-Za-z0-9._-]+$ ]] || die "SHA256SUMS names '${name}', which isn't a file name of a release"
      status="$(fetch "${bucket}" "desktop/releases/${version}/${name}" "${folder}/desktop/releases/${version}/${name}")"
      [[ ${status} == 200 ]] || die "SHA256SUMS names ${name}, which isn't in ${bucket}"
    done <"${sums}"
  fi
  node "${GENERATOR}" verify --version "${version}" --from "${folder}" --pubkey "${pubkey}" --signed-sums || die "release ${version} doesn't hold: nothing was promoted"
  if [[ -f ${folder}/desktop/releases/${version}/SHA256SUMS.asc ]]; then
    published_key_verifies production "$([[ -n ${dry} ]] && echo 1 || echo 0)" "${folder}/desktop/releases/${version}/SHA256SUMS"
  else
    log "release ${version} has no Linux file and no GPG signature: nothing is checked against the published release key"
  fi
  node "${GENERATOR}" promote --version "${version}" --base "$(base_of "${channel}")" --from "${folder}" --out "${work}/promote" \
    --pubkey "${pubkey}" --signed-sums || die "couldn't write the files that promote ${version}"
  if [[ -n ${dry} ]]; then
    mkdir -p -- "${dry}"
    while IFS= read -r key; do
      mkdir -p -- "$(dirname -- "${dry}/${key}")" && cp -- "${work}/promote/${key}" "${dry}/${key}" || die "cannot copy ${key}"
    done <"${work}/promote/PROMOTE_ORDER"
    log "dry run: release ${version} checked; current.json and the feed that promote it written to ${dry}"
    return
  fi
  live="${work}/live.json"
  status="$(fetch "${bucket}" desktop/latest.json "${live}")"
  if [[ ${status} == 200 ]] && ! node "${GENERATOR}" newer "${version}" "${live}"; then
    notice "${version} isn't newer than the feed live: the page and the feed go back to it, and apps that installed a newer version stay on theirs"
  fi
  while IFS= read -r key; do upload "${bucket}" "${key}" "${work}/promote/${key}"; done <"${work}/promote/PROMOTE_ORDER"
  while IFS= read -r key; do read_back "${bucket}" "${key}" "${work}/promote/${key}"; done <"${work}/promote/PROMOTE_ORDER"
  log "promoted ${version}: the page and the feed of ${bucket} offer it"
}

case "${1:-}" in
  assemble)
    [[ $# -ge 3 ]] || die "usage: desktop-release.sh assemble <channel> <version> --out <folder> --dmg <file> --archive <file> [--exe <file>] [--appimage <file>] [--deb <file>] [--home <folder>] [--dry-run]"
    shift
    assemble "$@"
    ;;
  publish)
    [[ $# -ge 3 ]] || die "usage: desktop-release.sh publish <channel> <folder> [--dry-run <dir>]"
    shift
    publish "$@"
    ;;
  promote)
    [[ $# -ge 3 ]] || die "usage: desktop-release.sh promote production <version> [--from <dir> --dry-run <out> [--pubkey <key>]]"
    shift
    promote "$@"
    ;;
  *) die "usage: desktop-release.sh assemble <channel> <version> --out <folder> ... | publish <channel> <folder> [--dry-run <dir>] | promote production <version> [...]" ;;
esac
