#!/usr/bin/env bash
# Windows' code signing for the desktop release (.github/workflows/desktop-release.yml, the windows job; docs/ops/desktop-release.md): Azure
# Artifact Signing (Microsoft's new name for Trusted Signing), through Microsoft's signtool and its signing library ("dlib"), with no
# certificate or secret on the runner: azure/login signs in to Azure with the job's GitHub OIDC token first, and the library uses that sign-in.
#
#   tools/ci/win-sign.sh setup             with WIN_SIGNING=on, on Windows: signtool and the signing library, each from its NuGet package pinned
#                                          by version and SHA-512 (nuget.org's own packageHash), unpacked under RUNNER_TEMP/win-sign; the
#                                          library's metadata.json from WIN_SIGNING_ENDPOINT, WIN_SIGNING_ACCOUNT and WIN_SIGNING_PROFILE; and the
#                                          bundler's sign command (bundle.windows.signCommand: this script's `sign`) in sign.json beside them,
#                                          which `tools/ci/rust.sh desktop installers` takes from SYLO_WIN_SIGN_CONFIG, so Tauri signs the app,
#                                          its uninstaller and the setup. Writes config=<sign.json> to GITHUB_OUTPUT. Without WIN_SIGNING=on it
#                                          says the build goes unsigned and writes nothing.
#   tools/ci/win-sign.sh sign <file>       what the bundler runs for each file it signs: signtool with the library, timestamped. rust.sh closes
#                                          the network to the bundler with proxy variables; signing needs Azure and the timestamp authority, so
#                                          this one command runs without them, and the bundler itself stays offline.
#   tools/ci/win-sign.sh verify <file>...  signtool's Authenticode check of each file (/pa), then that its signer is WIN_PUBLISHER: the
#                                          organization (O=) of the certificate's subject, exactly as Microsoft validated it.
set -Eeuo pipefail
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)); then
  printf 'error: bash 4.4 or later required, found %s\n' "${BASH_VERSION}" >&2
  exit 1
fi
shopt -s inherit_errexit
unset CDPATH
# A transfer that stalls ends, and --retry tries it again: curl waits forever by default, and a CI job sat on one for 40 minutes.
readonly CURL_BOUNDS=(--connect-timeout 20 --max-time 600 --speed-limit 102400 --speed-time 30)

# Each tool: its NuGet package, version, the package's SHA-512 (nuget.org's packageHash, in hex), and the folder of it that is unpacked. Both
# are Microsoft's; a bump takes the new version's packageHash from its catalog entry (docs/ops/desktop-release.md, "Bumping the signing tools").
readonly SIGNTOOL_PACKAGE=microsoft.windows.sdk.buildtools
readonly SIGNTOOL_VERSION=10.0.28000.2705
readonly SIGNTOOL_SHA512=e3b929e3678c6fcac5ddb8c3b991d59331916fd16bef0c85643213dac5abdd2b709d30a80c7222b037b448f586c1eaf0554c3f79040efcec436f46181db7cdbc
readonly SIGNTOOL_FOLDER=bin/10.0.28000.0/x64/
readonly DLIB_PACKAGE=microsoft.artifactsigning.client
readonly DLIB_VERSION=1.0.128
readonly DLIB_SHA512=98f06a691f4fc2fa22f19dcf8556733e98607fbef91a312c453b9b0798cc9088dae0acb36e389b552a11b4d2320324785b8541c2b51091a724c05bc5df5cbf95
readonly DLIB_FOLDER=bin/x64/
# Microsoft's timestamp authority for Artifact Signing: each signature carries its time, so it stays valid after the certificate (three days) lapses.
readonly TIMESTAMP=http://timestamp.acs.microsoft.com

die() {
  printf '::error::win-sign: %s\n' "$*" >&2
  exit 1
}
log() { printf '%s\n' "$*" >&2; }

on_windows() {
  case "$(uname -s)" in MINGW* | MSYS*) return 0 ;; *) return 1 ;; esac
}

# Downloads <package> <version> from nuget.org, checks it against <sha512>, and unpacks <folder> of it into <dir>.
fetch_package() {
  local package="$1" version="$2" sha512="$3" folder="$4" dir="$5" nupkg found
  nupkg="${dir}.nupkg"
  curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 3 "${CURL_BOUNDS[@]}" --output "${nupkg}" -- \
    "https://api.nuget.org/v3-flatcontainer/${package}/${version}/${package}.${version}.nupkg" || die "couldn't download ${package} ${version}"
  found="$(sha512sum <"${nupkg}")"
  [[ ${found%% *} == "${sha512}" ]] || { rm -f -- "${nupkg}"; die "${package} ${version} isn't the package pinned (SHA-512 mismatch)"; }
  # Only the folder named, each name checked to stay inside it.
  python3 -I - "${nupkg}" "${folder}" "${dir}" <<'PY' || die "couldn't unpack ${folder} of ${package}"
import pathlib, sys, zipfile
archive, folder, out = sys.argv[1], sys.argv[2], pathlib.Path(sys.argv[3])
count = 0
with zipfile.ZipFile(archive) as z:
    for info in z.infolist():
        name = info.filename
        if not name.startswith(folder) or name.endswith("/"):
            continue
        rest = pathlib.PurePosixPath(name[len(folder):])
        if rest.is_absolute() or ".." in rest.parts:
            sys.exit(f"{name} leaves {folder}")
        target = out.joinpath(*rest.parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(z.read(info))
        count += 1
if count == 0:
    sys.exit(f"nothing under {folder}")
PY
  rm -f -- "${nupkg}"
}

# A JSON string, for the files written here.
json_string() {
  python3 -I -c 'import json, sys; print(json.dumps(sys.argv[1]))' "$1"
}

setup() {
  local missing=() name dir metadata config bash_exe script
  if [[ ${WIN_SIGNING:-} != on ]]; then
    printf '::notice::WIN_SIGNING is not on: the Windows app, its uninstaller and its setup go unsigned\n' >&2
    return 0
  fi
  for name in WIN_SIGNING_ENDPOINT WIN_SIGNING_ACCOUNT WIN_SIGNING_PROFILE WIN_PUBLISHER; do
    [[ -n ${!name:-} ]] || missing+=("${name}")
  done
  ((${#missing[@]} == 0)) || die "WIN_SIGNING is on, but the windows-signing environment has no ${missing[*]}"
  [[ ${WIN_SIGNING_ENDPOINT} =~ ^https://[a-z0-9-]+\.codesigning\.azure\.net/?$ ]] ||
    die "WIN_SIGNING_ENDPOINT is '${WIN_SIGNING_ENDPOINT}', not an Artifact Signing endpoint (https://<region>.codesigning.azure.net/)"
  [[ ${WIN_SIGNING_ACCOUNT} =~ ^[A-Za-z0-9-]{3,24}$ && ${WIN_SIGNING_PROFILE} =~ ^[A-Za-z0-9-]{5,100}$ ]] ||
    die "WIN_SIGNING_ACCOUNT and WIN_SIGNING_PROFILE are Azure names: letters, digits and dashes"
  on_windows || die "Windows signing runs on Windows"
  [[ -n ${RUNNER_TEMP:-} ]] || die "RUNNER_TEMP isn't set"
  dir="${RUNNER_TEMP}/win-sign"
  rm -rf -- "${dir}" && mkdir -p -- "${dir}"
  fetch_package "${SIGNTOOL_PACKAGE}" "${SIGNTOOL_VERSION}" "${SIGNTOOL_SHA512}" "${SIGNTOOL_FOLDER}" "${dir}/signtool"
  fetch_package "${DLIB_PACKAGE}" "${DLIB_VERSION}" "${DLIB_SHA512}" "${DLIB_FOLDER}" "${dir}/dlib"
  [[ -f ${dir}/signtool/signtool.exe && -f ${dir}/dlib/Azure.CodeSigning.Dlib.dll ]] || die "the packages hold no signtool.exe or Azure.CodeSigning.Dlib.dll"
  metadata="${dir}/metadata.json"
  # The library signs in with Azure CLI's sign-in (azure/login's, by OIDC) alone: every other way it knows is excluded, so nothing on the
  # runner (an environment variable, a managed identity) can sign in instead.
  printf '{"Endpoint":%s,"CodeSigningAccountName":%s,"CertificateProfileName":%s,"CorrelationId":%s,"ExcludeCredentials":["EnvironmentCredential","WorkloadIdentityCredential","ManagedIdentityCredential","SharedTokenCacheCredential","VisualStudioCredential","VisualStudioCodeCredential","AzurePowerShellCredential","AzureDeveloperCliCredential","InteractiveBrowserCredential"]}\n' \
    "$(json_string "${WIN_SIGNING_ENDPOINT}")" "$(json_string "${WIN_SIGNING_ACCOUNT}")" "$(json_string "${WIN_SIGNING_PROFILE}")" \
    "$(json_string "sylo-desktop-${GITHUB_RUN_ID:-local}")" >"${metadata}"
  config="${dir}/sign.json"
  # Tauri runs the command for each file it signs, %1 its path; the object form keeps each argument whole, spaces and all. Git's bash.exe
  # (not usr/bin's) sets up its own PATH, as a program the bundler starts has none of Git Bash's.
  bash_exe="$(cygpath -w -- /)"
  bash_exe="${bash_exe%\\}\\bin\\bash.exe"
  [[ -f $(cygpath -u -- "${bash_exe}") ]] || die "no Git Bash at ${bash_exe}"
  script="$(cygpath -m -- "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/win-sign.sh")"
  printf '{"bundle":{"windows":{"signCommand":{"cmd":%s,"args":[%s,"sign","%%1"]}}}}\n' "$(json_string "${bash_exe}")" "$(json_string "${script}")" >"${config}"
  log "Windows signing is set up: signtool ${SIGNTOOL_VERSION} and the Artifact Signing library ${DLIB_VERSION}, account ${WIN_SIGNING_ACCOUNT}, profile ${WIN_SIGNING_PROFILE}"
  if [[ -n ${GITHUB_OUTPUT:-} ]]; then
    printf 'config=%s\n' "${config}" >>"${GITHUB_OUTPUT}"
  else
    printf '%s\n' "${config}"
  fi
}

# One file signed, as the bundler asks: signtool with the library and its metadata, SHA-256, timestamped, without the proxy variables rust.sh
# closed the bundler's network with.
sign() {
  local file="$1" dir="${RUNNER_TEMP:-}/win-sign" name
  [[ -n ${RUNNER_TEMP:-} ]] || die "RUNNER_TEMP isn't set"
  name="$(basename -- "$(cygpath -u -- "${file}")")"
  [[ -f ${dir}/signtool/signtool.exe && -f ${dir}/dlib/Azure.CodeSigning.Dlib.dll && -f ${dir}/metadata.json ]] || die "run win-sign.sh setup first"
  [[ -f ${file} ]] || die "no file to sign at ${file}"
  env -u HTTPS_PROXY -u https_proxy -u HTTP_PROXY -u http_proxy -u ALL_PROXY -u all_proxy "${dir}/signtool/signtool.exe" sign /v /fd SHA256 \
    /tr "${TIMESTAMP}" /td SHA256 /dlib "$(cygpath -w -- "${dir}/dlib/Azure.CodeSigning.Dlib.dll")" /dmdf "$(cygpath -w -- "${dir}/metadata.json")" \
    "${file}" >&2 || die "signtool couldn't sign ${name}"
  log "signed ${name}"
}

# The organization (O=) of an X.500 subject as Windows prints it ("CN=Sylo, O=Sylo Inc., L=..., C=US", a value with a comma quoted).
organization_of() {
  python3 -I -c '
import re, sys
for match in re.finditer(r"(?:^|,\s*)O=(\"(?:[^\"]|\"\")*\"|[^,]*)", sys.argv[1]):
    value = match.group(1)
    print(value[1:-1].replace("\"\"", "\"") if value.startswith("\"") else value.strip())
    break
' "$1"
}

verify() {
  local file signtool subject organization
  (($# > 0)) || die "usage: win-sign.sh verify <file>..."
  [[ -n ${WIN_PUBLISHER:-} ]] || die "verify checks the signer against WIN_PUBLISHER, which isn't set"
  on_windows || die "Windows signatures are checked on Windows"
  signtool="${RUNNER_TEMP:?}/win-sign/signtool/signtool.exe"
  [[ -f ${signtool} ]] || die "no signtool: run win-sign.sh setup first"
  for file in "$@"; do
    [[ -f ${file} ]] || die "no file at ${file}"
    "${signtool}" verify /pa /v "$(cygpath -w -- "${file}")" >&2 || die "${file##*/} has no valid Authenticode signature"
    subject="$(FILE="$(cygpath -w -- "${file}")" powershell.exe -NoProfile -NonInteractive -Command \
      '$s = Get-AuthenticodeSignature -LiteralPath $env:FILE; if ($s.Status -ne "Valid") { exit 2 }; $s.SignerCertificate.Subject')" ||
      die "Windows doesn't call ${file##*/}'s signature valid"
    organization="$(organization_of "${subject//$'\r'/}")"
    [[ ${organization} == "${WIN_PUBLISHER}" ]] || die "${file##*/} is signed by '${organization}', not WIN_PUBLISHER '${WIN_PUBLISHER}'"
    log "${file##*/}: signed by ${organization}, timestamped, valid"
  done
}

case "${1:-}" in
  setup)
    [[ $# == 1 ]] || die "usage: win-sign.sh setup"
    setup
    ;;
  sign)
    [[ $# == 2 ]] || die "usage: win-sign.sh sign <file>"
    on_windows || die "Windows signing runs on Windows"
    sign "$2"
    ;;
  verify)
    shift
    verify "$@"
    ;;
  organization)
    # For the tests: the organization of a subject.
    [[ $# == 2 ]] || die "usage: win-sign.sh organization <subject>"
    organization_of "$2"
    ;;
  *) die "usage: win-sign.sh setup | sign <file> | verify <file>..." ;;
esac
