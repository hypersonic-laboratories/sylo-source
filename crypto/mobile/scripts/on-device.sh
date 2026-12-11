#!/usr/bin/env bash
# Runs the mobile binding's checks on a running Android emulator or iOS simulator (CI's, or one of yours):
#   tests <platform>        the binding's Rust tests, which `tools/ci/rust.sh mobile <platform> tests` built and listed in
#                           crypto/target/mobile-tests-<platform>.txt: each runs on the device as a program of its own
#   check android <apk>     the check app (crypto/mobile-check), installed and started: its line in the device's log must show every vector
#                           case, every step of a phone's flow and of the app's key module passing, through the generated bindings and
#                           the native modules
#   check ios <app>         the same on the booted simulator, for a built .app
# It needs adb on PATH for Android, and Xcode's simctl for iOS.
set -Eeuo pipefail
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)); then
  printf 'error: bash 4.4 or later required, found %s\n' "${BASH_VERSION}" >&2
  exit 1
fi
shopt -s inherit_errexit
unset CDPATH
# Git Bash on Windows would turn the device's paths (/data/local/tmp) into Windows paths; elsewhere this does nothing.
export MSYS_NO_PATHCONV=1

# Where the tests run on Android: a folder a shell user may write and execute in.
readonly DEVICE_DIR=/data/local/tmp/sylo-crypto-mobile
readonly APP_ID=im.sylo.crypto.check
# The check runs every vector case before it logs; on CI's emulator that takes a few minutes.
readonly CHECK_SECONDS=900

log() { printf '%s\n' "$*" >&2; }
die() {
  log "error: $*"
  exit 1
}

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)"

# Runs one test binary on the device; a run passes only when it exits 0 and says its tests passed.
run_test() {
  local platform="$1" binary="$2" name said
  name="$(basename -- "${binary}")"
  log "== ${name} on ${platform}"
  # Neither may read the caller's stdin, which holds the rest of the list.
  if [[ ${platform} == android ]]; then
    adb push "${binary}" "${DEVICE_DIR}/${name}" >/dev/null </dev/null
    said="$(adb shell "chmod 755 ${DEVICE_DIR}/${name} && ${DEVICE_DIR}/${name}; echo \"exit=\$?\"" </dev/null)"
  else
    said="$(xcrun simctl spawn booted "${binary}" 2>&1 </dev/null; echo "exit=$?")"
  fi
  printf '%s\n' "${said}" >&2
  [[ ${said} == *"exit=0"* && ${said} == *"test result: ok."* && ${said} != *"test result: FAILED"* ]]
}

tests() {
  local platform="$1" list binary failed=0
  list="${root}/crypto/target/mobile-tests-${platform}.txt"
  [[ -s ${list} ]] || die "no test binaries listed in ${list}: run tools/ci/rust.sh mobile ${platform} tests first"
  if [[ ${platform} == android ]]; then
    adb wait-for-device
    adb shell "rm -rf ${DEVICE_DIR} && mkdir -p ${DEVICE_DIR}"
  fi
  while IFS= read -r binary; do
    binary="${binary%$'\r'}"
    if [[ -z ${binary} ]]; then continue; fi
    run_test "${platform}" "${binary}" || failed=1
  done <"${list}"
  if ((failed != 0)); then die "the binding's tests failed on ${platform}"; fi
  log "the binding's tests passed on ${platform}"
}

# The check app's line, once it has logged one: `sylo-crypto-check {...}`.
check_line() {
  if [[ $1 == android ]]; then
    adb logcat -d -s ReactNativeJS:I | grep -o 'sylo-crypto-check {.*}' | tail -n 1 || true
  else
    xcrun simctl spawn booted log show --last 20m --style compact --predicate 'eventMessage CONTAINS "sylo-crypto-check"' 2>/dev/null |
      grep -o 'sylo-crypto-check {.*}' | tail -n 1 || true
  fi
}

check() {
  local platform="$1" build="$2" line="" waited=0
  [[ -e ${build} ]] || die "no build of the check app at ${build}"
  if [[ ${platform} == android ]]; then
    adb wait-for-device
    adb install -r "${build}" >&2
    adb logcat -c
    adb shell am start -n "${APP_ID}/.MainActivity" >&2
  else
    xcrun simctl install booted "${build}"
    xcrun simctl launch booted "${APP_ID}" >&2
  fi
  while [[ -z ${line} ]] && ((waited < CHECK_SECONDS)); do
    sleep 5
    waited=$((waited + 5))
    line="$(check_line "${platform}")"
  done
  [[ -n ${line} ]] || die "the check app logged nothing in ${CHECK_SECONDS} seconds"
  log "${line}"
  # Every vector case and every step passed, and there were some of each.
  node -e '
    const report = JSON.parse(process.argv[1].slice("sylo-crypto-check ".length));
    const good = (part) => part && !part.error && part.failed.length === 0 && part.passed > 0;
    if (!good(report.vectors) || !good(report.flow) || !good(report.keys)) process.exit(1);
    console.error(`${report.vectors.passed} vector cases, ${report.flow.passed} steps of the flow and ${report.keys.passed} of the keys passed`);' "${line}" ||
    die "the check app found failures on ${platform}"
}

main() {
  local mode="${1:-}" platform="${2:-}"
  [[ ${platform} == android || ${platform} == ios ]] || die "usage: on-device.sh tests <android|ios> | check <android|ios> <build>"
  case ${mode} in
    tests) tests "${platform}" ;;
    check) check "${platform}" "${3:?the build of the check app: an .apk for Android, an .app for iOS}" ;;
    *) die "no mode named ${mode}: tests or check" ;;
  esac
}

main "$@"
