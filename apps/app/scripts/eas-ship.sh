#!/usr/bin/env bash
# Ships the app's JavaScript to installed phone builds, and builds the native app when asked. Every build and update talks to staging, but
# production's store build, which talks to production alone and takes no update. A staging
# build takes updates from its profile's channel, `staging` for all but review builds. Usage, from apps/app, with EXPO_TOKEN, EAS_CLI_VERSION
# and EXPO_PUBLIC_API_URL (staging's backend) set, and the other build settings that apply (README.md):
#   scripts/eas-ship.sh update            publishes the staging update for each of PLATFORMS (android, or android,ios), with BRANCH and SHA
#                                         set, uploads its source maps to our GlitchTip with GLITCHTIP_UPLOAD_TOKEN (scripts/sourcemaps.mts),
#                                         and warns for each platform whose store builds (Play's, TestFlight's) have none with its
#                                         fingerprint, which the update can't reach until one is built. It starts no build
#   scripts/eas-ship.sh update review     publishes the review channel's update for both platforms, with BRANCH and SHA set, and uploads its
#                                         source maps as staging's. Only review builds take it, so when either platform has none with its
#                                         fingerprint it fails and publishes nothing: new review builds are due instead. It starts no
#                                         build, and nothing else this script does publishes to that channel
#   scripts/eas-ship.sh due <testflight|play|staging>...
#                                         prints, for the workflow, which of the builds asked for are due, each true or false: android=
#                                         and ios= (staging's, for each of PLATFORMS), play= and testflight=. Each is named in the job's
#                                         summary, built or skipped. It publishes nothing and starts no build
#   scripts/eas-ship.sh build <platform>  starts the staging build for android or ios
#   scripts/eas-ship.sh build ios testflight
#                                         starts an App Store build and submits it to TestFlight once it's built
#   scripts/eas-ship.sh build android play
#                                         starts an App Bundle build for Google Play, and submits it to Play's internal testing once
#                                         it's built only when PLAY_SUBMIT=true, as EAS then holds a Play service account key
#   scripts/eas-ship.sh build <platform> review
#                                         starts a review build, for a store submission: iOS's goes to TestFlight once built, Android's to
#                                         Play's internal testing only when PLAY_SUBMIT=true. Its version and build number go to the job's
#                                         summary (GITHUB_STEP_SUMMARY), so whoever submits picks that build in the store's console
#   scripts/eas-ship.sh build <platform> production
#                                         starts production's store build (eas.production.json), from a clean tree whose eas.json is the
#                                         committed one and with no other .env file beside it, with EXPO_PUBLIC_SYLO_RELEASE HEAD's full id and
#                                         EXPO_PUBLIC_GLITCHTIP_DSN production's or empty, and no other build setting: it refuses a backend or
#                                         edge address, a dev variant and every other EXPO_PUBLIC_, SYLO_APP_ or SYLO_DEV_ value. iOS's is
#                                         uploaded to App Store Connect once built, Android's to Play's internal testing as a draft only when
#                                         PLAY_SUBMIT=true. Its version and build number go to the job's summary, as a review build's do
#
# A build of a profile is due when no build of that profile has the platform's fingerprint (the hash of everything native: dependencies,
# config, plugins, the crypto core's sources and the media only builds carry), or when FORCE_BUILD=true: a build that has it is reached by the
# update alone. A build links the crypto core's
# libraries, which tools/ci/rust.sh builds into crypto/mobile just before (`mobile <platform> release`): EAS packages them and compiles no Rust.
# EAS's servers see none of this environment, so `build` writes the build settings to .env, which Expo reads as it bundles the build's JavaScript,
# with the build's profile, which only the build's own JavaScript carries.
set -Eeuo pipefail
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)); then
  printf 'error: bash 4.4 or later required, found %s\n' "${BASH_VERSION}" >&2
  exit 1
fi
shopt -s inherit_errexit
unset CDPATH

# Expo's CLIs send no usage data: this script and everything it starts.
export EXPO_NO_TELEMETRY=1 DISABLE_EAS_ANALYTICS=1 npm_config_ignore_scripts=true
unset EAS_CLI_SENTRY_DSN
# `eas update` runs Metro with one worker per core, which on a 16-core runner outgrew its 10 GiB slice and got the whole runner stopped by the
# kernel OOM kill. metro.config.js reads the cap; the heap cap keeps the exporting node under it too.
export SYLO_METRO_MAX_WORKERS="${SYLO_METRO_MAX_WORKERS:-4}" NODE_OPTIONS="--max-old-space-size=4096${NODE_OPTIONS:+ ${NODE_OPTIONS}}"
# The GlitchTip upload token reaches the source map upload alone, never EAS's CLI.
readonly UPLOAD_TOKEN="${GLITCHTIP_UPLOAD_TOKEN:-}"
unset GLITCHTIP_UPLOAD_TOKEN

# The environment every phone build and update talks to for now, whatever its profile and channel: the two are separate things.
readonly SYLO_ENV=staging
# EAS's own environments hold the variables Expo keeps for a build: staging builds take EAS's production.
readonly ENVIRONMENT=production
readonly ANDROID_ABIS=(arm64-v8a armeabi-v7a x86_64 x86)
# What both the update and the build carry: the environment, staging's backend, our GlitchTip's DSN and the commit.
readonly SETTINGS=(EXPO_PUBLIC_SYLO_ENV EXPO_PUBLIC_API_URL EXPO_PUBLIC_GLITCHTIP_DSN EXPO_PUBLIC_SYLO_RELEASE)
# The store builds each platform's testers install, which a staging update has to reach, and how the summary names them.
declare -rA STORE_PROFILE=([android]=play [ios]=testflight)
declare -rA STORE_NAME=([play]=Play [testflight]=TestFlight)

log() { printf '%s\n' "$*" >&2; }
die() {
  log "error: $*"
  exit 1
}

# A line for the job's summary (GITHUB_STEP_SUMMARY), said too as the annotation of the kind given, a notice by default.
say() {
  printf '::%s::%s\n' "${2:-notice}" "$1" >&2
  [[ -z ${GITHUB_STEP_SUMMARY:-} ]] || printf -- '- %s\n' "$1" >>"${GITHUB_STEP_SUMMARY}"
}

# EAS's CLI, its own output on stderr: stdout carries only what `due` prints for the workflow.
eas() { npx --yes "eas-cli@${EAS_CLI_VERSION}" "$@" >&2; }

# Whether a build of the platform and profile has the fingerprint and hasn't failed or been cancelled.
has_build() {
  local platform="$1" profile="$2" fingerprint="$3"
  npx --yes "eas-cli@${EAS_CLI_VERSION}" build:list --non-interactive --json --platform "${platform}" --build-profile "${profile}" \
    --runtime-version "${fingerprint}" --limit 5 |
    node -e 'const builds = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      process.exitCode = builds.some((build) => build.status !== "ERRORED" && build.status !== "CANCELED") ? 0 : 1;'
}

# Uploads the source maps of the platform's update, which `eas update` left in dist/; it skips with a notice without the token, and a failed
# upload only warns: the update is out either way.
upload_sourcemaps() {
  GLITCHTIP_UPLOAD_TOKEN="${UPLOAD_TOKEN}" node "$(dirname -- "${BASH_SOURCE[0]}")/sourcemaps.mts" update "$1" >&2 ||
    log "warning: the ${1} update's source maps weren't uploaded"
}

# The fingerprint a build of the platform and profile has, as EAS computes it: under that profile's own settings.
fingerprint_of() (
  export_profile_env "$2"
  pnpm exec expo-updates runtimeversion:resolve --platform "$1" |
    node -e 'const { runtimeVersion } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      if (typeof runtimeVersion !== "string" || runtimeVersion === "") { process.exitCode = 1; } else { process.stdout.write(runtimeVersion); }'
)

# The platforms whose bundle is over its budget, missing or empty, found by check_bundle_budget and failed at the end of the run.
OVER_BUDGET=()

# Holds the platform's bundle, which `eas update` left in dist/ (it empties dist/ for each platform it publishes), to tools/bundle-budget.json:
# every update downloads the whole bundle, so an over-budget one fails the job with the budget's plain message. EAS exports and publishes in
# one step, so the update is out by the time this runs, and failing here would leave the run half done (the source maps not uploaded, the other
# platform not published). So it only records the platform; fail_over_budget fails the run once every platform is published and its source maps
# are up. The failure is what tells the author to cut the weight or raise the budget.
check_bundle_budget() {
  node "$(dirname -- "${BASH_SOURCE[0]}")/../../../tools/src/bundle-budget.ts" check dist --platform "$1" >&2 || OVER_BUDGET+=("$1")
}

# Fails the run, after everything is published, when a platform's bundle was over its budget, missing or empty.
fail_over_budget() {
  ((${#OVER_BUDGET[@]} == 0)) ||
    die "the size budget (tools/bundle-budget.json) failed for: ${OVER_BUDGET[*]}; the updates are published, see the message above"
}

# Publishes the channel's update for the platform under the settings of the build profile it is for, as only a build with the update's fingerprint
# takes it, then uploads its source maps and checks its bundle against the size budget.
publish() {
  local channel="$1" platform="$2" profile="$3"
  log "Publishing the ${channel} update for ${platform}."
  # Unsigned until the security pass, which signs the updates (EAS_UPDATE_PRIVATE_KEY, --private-key-path).
  (
    export_profile_env "${profile}"
    # A review update names its profile, as a review build's own bundle does: the app keeps chats out of what a store reviews (src/release.ts).
    if [[ ${profile} == review ]]; then export EXPO_PUBLIC_SYLO_BUILD_PROFILE=review; fi
    eas update --non-interactive --channel "${channel}" --environment "${ENVIRONMENT}" --platform "${platform}" --message "${BRANCH}@${SHA:0:12}"
  ) || die "the ${channel} update for ${platform} did not publish"
  upload_sourcemaps "${platform}"
  check_bundle_budget "${platform}"
}

# Each platform's update is made as its store build is, which is what testers install: a staging build installed from a link has another fingerprint
# and takes none. Starts no build: where no store build has the update's fingerprint, it warns that the update reaches no tester until the nightly
# run builds one, or one is started by hand.
update_staging() {
  [[ ${PLATFORMS:?} =~ ^(android|android,ios)$ ]] || die "PLATFORMS is android or android,ios"
  local platform fingerprint store
  for platform in android ios; do
    [[ ,${PLATFORMS}, == *",${platform},"* ]] || continue
    store="${STORE_PROFILE[${platform}]}"
    publish staging "${platform}" "${store}"
    fingerprint="$(fingerprint_of "${platform}" "${store}")" || die "no fingerprint for ${platform}"
    if has_build "${platform}" "${store}" "${fingerprint}"; then
      log "A ${STORE_NAME[${store}]} build has fingerprint ${fingerprint}: the update reaches it."
    else
      say "No ${STORE_NAME[${store}]} build has this commit's native fingerprint (${fingerprint}), so its ${platform} update reaches no tester \
until the nightly run builds a ${STORE_NAME[${store}]} build, or one is started by hand (apps/app/README.md, Phones)." warning
    fi
  done
  fail_over_budget
}

# Exports the env of an eas.json build profile (its extends chain merged), so a command computing a fingerprint sees what that profile's builds do:
# EXPO_PUBLIC_SYLO_STORE=1 changes the native fingerprint, and an update reaches only the builds whose fingerprint it has. Called in a subshell, so
# one profile's settings never reach the next command's.
export_profile_env() {
  local lines line
  lines="$(node -e 'const { build } = JSON.parse(require("node:fs").readFileSync("eas.json", "utf8"));
    const chain = (name) => (build[name].extends ? chain(build[name].extends) : []).concat([build[name].env ?? {}]);
    for (const [key, value] of Object.entries(Object.assign({}, ...chain(process.argv[1])))) console.log(`${key}=${value}`);' "$1")" ||
    die "eas.json's settings for the $1 profile can't be read"
  while IFS= read -r line; do
    [[ -z ${line} ]] || export "${line?}" || die "eas.json's settings for the $1 profile hold one that can't be exported"
  done <<<"${lines}"
}

# Both platforms, as a store reviews both. Only review builds with the update's fingerprint take it, so an update that would miss the review
# builds of either platform is refused before anything is published. It never starts a build.
update_review() {
  local platform fingerprint missing=0
  for platform in android ios; do
    fingerprint="$(fingerprint_of "${platform}" review)" || die "no fingerprint for ${platform}"
    if has_build "${platform}" review "${fingerprint}"; then
      log "A review build for ${platform} has fingerprint ${fingerprint}: the update reaches it."
    else
      printf '::error::No review build for %s has fingerprint %s, so this update would reach no phone.\n' "${platform}" "${fingerprint}" >&2
      missing=$((missing + 1))
    fi
  done
  ((missing == 0)) || die "no review build has this fingerprint: make new review builds instead"
  for platform in android ios; do
    publish review "${platform}" review
  done
  fail_over_budget
}

# The channel comes from the command line alone, never from the environment: only `update review` publishes to the review channel.
update() {
  : "${BRANCH:?}" "${SHA:?}"
  [[ ${SHA} =~ ^[0-9a-f]{40}$ ]] || die "SHA must be a commit SHA"
  case ${1:-staging} in
    staging) update_staging ;;
    review) update_review ;;
    *) die "the channel is staging or review" ;;
  esac
}

# Which of the builds asked for are due, as android=, ios= (staging's), play= and testflight= lines for the workflow, each named in the job's
# summary: one is due when no build of its profile has the fingerprint that profile gives the platform, or when FORCE_BUILD=true. Staging's take each of PLATFORMS.
due() {
  (($# > 0)) || die "name the builds asked for: testflight, play or staging"
  [[ ${PLATFORMS:?} =~ ^(android|android,ios)$ ]] || die "PLATFORMS is android or android,ios"
  [[ ${FORCE_BUILD:-false} =~ ^(true|false)$ ]] || die "FORCE_BUILD is true or false"
  local -A asked=()
  local name key platform profile label fingerprint
  for name in "$@"; do
    [[ ${name} =~ ^(testflight|play|staging)$ ]] || die "the builds asked for are testflight, play or staging"
    asked[${name}]=1
  done
  for key in android ios play testflight; do
    case ${key} in
      android | ios) platform="${key}" profile=staging label="The staging build for ${key}" ;;
      play) platform=android profile=play label="The Play build" ;;
      testflight) platform=ios profile=testflight label="The TestFlight build" ;;
    esac
    if [[ -z ${asked[${profile}]:-} ]]; then
      printf '%s=false\n' "${key}"
      continue
    fi
    if [[ ,${PLATFORMS}, != *",${platform},"* && ${profile} == staging ]]; then
      say "${label}: skipped, as staging builds take iOS only while APP_IOS is true."
      printf '%s=false\n' "${key}"
      continue
    fi
    fingerprint="$(fingerprint_of "${platform}" "${profile}")" || die "no fingerprint for ${platform}"
    if [[ ${FORCE_BUILD:-false} == true ]]; then
      say "${label}: starting, as the run forces it."
      printf '%s=true\n' "${key}"
    elif has_build "${platform}" "${profile}" "${fingerprint}"; then
      say "${label}: skipped, as one already has this commit's native fingerprint (${fingerprint}) and takes this commit by update. Run again \
with force ticked to build anyway."
      printf '%s=false\n' "${key}"
    else
      say "${label}: starting, as none has this commit's native fingerprint (${fingerprint})."
      printf '%s=true\n' "${key}"
    fi
  done
}

# Whether the crypto core's libraries for the platform are where the binding's native build links them from.
has_libraries() {
  local binding abi
  binding="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../crypto/mobile" && pwd)" || return 1
  case $1 in
    android)
      for abi in "${ANDROID_ABIS[@]}"; do
        [[ -s ${binding}/android/src/main/jniLibs/${abi}/libsylo_crypto_mobile.a ]] || return 1
      done
      ;;
    ios)
      [[ -s ${binding}/build/SyloCryptoMobile.xcframework/Info.plist && -s ${binding}/build/SyloCryptoMobile.xcframework/ios-arm64/libsylo_crypto_mobile.a &&
        -s ${binding}/build/SyloCryptoMobile.xcframework/ios-arm64-simulator/libsylo_crypto_mobile.a ]]
      ;;
  esac
}

# The crypto library files a platform's build links, by their fixed paths (never found by searching: a tree that lacks one must refuse, not pass), one a line.
# iOS: the static library of each xcframework slice, as xcodebuild lays them out.
library_files() {
  local binding abi
  binding="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../crypto/mobile" && pwd)" || return 1
  case $1 in
    android) for abi in "${ANDROID_ABIS[@]}"; do printf '%s\n' "${binding}/android/src/main/jniLibs/${abi}/libsylo_crypto_mobile.a"; done ;;
    ios)
      printf '%s\n' "${binding}/build/SyloCryptoMobile.xcframework/ios-arm64/libsylo_crypto_mobile.a" \
        "${binding}/build/SyloCryptoMobile.xcframework/ios-arm64-simulator/libsylo_crypto_mobile.a"
      find "${binding}/build/SyloCryptoMobile.xcframework" -name '*.a' 2>/dev/null || true
      ;;
  esac
}

# The build settings this environment holds, as .env lines.
settings() {
  local name
  for name in "${SETTINGS[@]}"; do
    [[ -z ${!name:-} ]] || printf '%s=%s\n' "${name}" "${!name}"
  done
}

# The version, build number and page of the platform's build in `eas build --json`'s answer, tab-separated.
readonly BUILD_FIELDS='
  const builds = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const build = Array.isArray(builds) ? builds.find((each) => String(each?.platform).toLowerCase() === process.argv[1]) : undefined;
  const fields = [build?.appVersion, build?.appBuildVersion, build?.id];
  if (!fields.every((field) => typeof field === "string" && /^[A-Za-z0-9._-]+$/.test(field))) {
    process.exitCode = 1;
  } else {
    const [version, number, id] = fields;
    const owner = build.app?.ownerAccount?.name;
    const slug = build.app?.slug;
    const named = [owner, slug].every((part) => typeof part === "string" && /^[A-Za-z0-9._-]+$/.test(part));
    const page = named ? `https://expo.dev/accounts/${owner}/projects/${slug}/builds/${id}` : `EAS build ${id}`;
    process.stdout.write([version, number, page].join("\t"));
  }'

# Where a review or production build goes once it's built, as the summary says it. Production's is offered to no tester by the upload itself: a
# draft on Play's internal track, and on TestFlight whatever the app's groups there are set to take.
declare -rA STORE_IOS=([review]="submitted to TestFlight once it's built" [production]="uploaded to App Store Connect once it's built")
declare -rA STORE_ANDROID=(
  [review]="submitted to Play's internal testing once it's built"
  [production]="uploaded to Play's internal testing as a draft once it's built"
)

# Starts the platform's review or production build, and names its version and build number (App Store Connect's build, Play's version code) for
# whoever submits it, who picks the build by that number in the store's console.
numbered_build() {
  local platform="$1" profile="$2" submit=() store started fields version number page named
  if [[ ${platform} == ios ]]; then
    submit=(--auto-submit-with-profile "${profile}")
    store="${STORE_IOS[${profile}]}"
  elif [[ ${PLAY_SUBMIT:-false} == true ]]; then
    submit=(--auto-submit-with-profile "${profile}")
    store="${STORE_ANDROID[${profile}]}"
  else
    store="not submitted, as PLAY_SUBMIT isn't true: upload its .aab in Play Console"
  fi
  started="$(npx --yes "eas-cli@${EAS_CLI_VERSION}" build --non-interactive --no-wait --json --platform "${platform}" --profile "${profile}" "${submit[@]}")"
  # The build has started either way, so an answer this can't read only warns.
  if ! fields="$(node -e "${BUILD_FIELDS}" "${platform}" <<<"${started}")"; then
    printf "::warning::The %s %s build started, but EAS's answer named no version and build number: the build's page on Expo has them.\n" \
      "${platform}" "${profile}" >&2
    return 0
  fi
  IFS=$'\t' read -r version number page <<<"${fields}"
  named="build ${number}"
  [[ ${platform} == ios ]] || named="version code ${number}"
  say "${profile^} build for ${platform}: version ${version}, ${named}, ${store} (${page})"
}

# The crypto core's libraries for the platform are in place, and hold staging's and production's key page origins only, whatever the environment
# says: never an owner's dev origin left by a swapped build.
check_libraries() {
  local platform="$1" libs
  has_libraries "${platform}" || die "the crypto core's ${platform} libraries aren't in crypto/mobile: tools/ci/rust.sh mobile ${platform} release"
  mapfile -t libs < <(library_files "${platform}" | sort -u)
  "$(dirname -- "${BASH_SOURCE[0]}")/../../../tools/ci/key-origins.sh" --store "${libs[@]}" || die "a crypto library holds a key page origin a store build may not carry"
}

# Our GlitchTip for production, the only place a production build's DSN may name (src/core/errors/options.ts holds the app to the same host).
readonly PRODUCTION_DSN='^https://[A-Za-z0-9]+@errors\.sylo\.im/[0-9]+$'

# Refuses every build setting a production build may not be started with: the app's own (EXPO_PUBLIC_*), a build variant's (SYLO_APP_*) and a dev
# build's (SYLO_DEV_*), each by its prefix so a setting added later is refused too. An empty value is no value. What is left is the DSN and the commit.
refuse_other_settings() {
  local name
  while IFS= read -r name; do
    [[ -n ${!name:-} ]] || continue
    case ${name} in
      EXPO_PUBLIC_GLITCHTIP_DSN | EXPO_PUBLIC_SYLO_RELEASE) ;;
      EXPO_PUBLIC_SYLO_ENV | SYLO_APP_PROFILE) [[ ${!name} == production ]] || die "a production build can't be started with ${name}=${!name}" ;;
      *) die "a production build takes no ${name}: it carries production's own addresses and nothing to test with" ;;
    esac
  done < <(compgen -v | grep -E '^(EXPO_PUBLIC_|SYLO_APP_|SYLO_DEV_)' || true)
}

# eas.json is one of the files every build's native fingerprint is made from, so production's profile is kept out of it, in eas.production.json:
# added there, it would change staging's fingerprint and leave every installed staging build without updates until new ones were made. EAS's CLI
# reads eas.json alone and uploads this folder as it stands, so production's config stands in for it while the build starts, and eas.json is put
# back when the script ends, however it ends.
#
# A run holds a lock for as long as eas.json is swapped: a folder in the checkout's git directory (so it is in no upload and no `git status`),
# with the kept eas.json inside. A run killed outright (SIGKILL) leaves both the lock and the swapped file: the next production build there
# refuses until `git checkout -- eas.json` and the lock's removal, and a second one in the same checkout is refused while one runs, as the two
# would share eas.json and .env. No other command of this script looks: a staging command run in such a checkout does not notice the swap.
readonly SWAP_RECOVERY="put it back with \`git checkout -- eas.json\` (from apps/app)"
SWAP_LOCK=""
restore_config() {
  [[ -n ${SWAP_LOCK} && -d ${SWAP_LOCK} ]] || return 0
  [[ ! -s ${SWAP_LOCK}/eas.json ]] || cp -- "${SWAP_LOCK}/eas.json" eas.json
  rm -rf -- "${SWAP_LOCK}"
}

# Whether eas.json here differs from the committed one: 0 when it does, 1 when it is the committed one, 2 when git can't say (no checkout).
config_changed() {
  local changed
  changed="$(git status --porcelain -- eas.json 2>/dev/null)" || return 2
  [[ -n ${changed} ]]
}

# Takes the lock, before .env or eas.json is written. mkdir is the test and the taking in one step.
take_swap_lock() {
  local git_dir status=0
  [[ -s eas.production.json && -s eas.json ]] || die "eas.production.json and eas.json must both be here: run this from apps/app"
  config_changed || status=$?
  ((status != 2)) || die "a production build starts only from a git checkout"
  ((status != 0)) || die "eas.json is not the committed one: ${SWAP_RECOVERY}"
  node -e 'const { build } = JSON.parse(require("node:fs").readFileSync("eas.json", "utf8")); process.exitCode = build?.staging && !build.production ? 0 : 1;' ||
    die "eas.json holds no staging profile, or a production one: it is not staging's config. ${SWAP_RECOVERY^}"
  git_dir="$(git rev-parse --absolute-git-dir)" || die "a production build starts only from a git checkout"
  mkdir -- "${git_dir}/sylo-eas-ship.lock" 2>/dev/null ||
    die "another build holds this checkout (${git_dir}/sylo-eas-ship.lock), or one was killed and left eas.json swapped: once none is running, \
${SWAP_RECOVERY} and remove that folder"
  SWAP_LOCK="${git_dir}/sylo-eas-ship.lock"
  trap restore_config EXIT
}

use_production_config() {
  cp -- eas.json "${SWAP_LOCK}/eas.json"
  cp -- eas.production.json eas.json
}

# The build is of exactly the commit it names: HEAD's full id, in a tree with nothing changed or untracked. What this script writes (.env, the
# crypto core's libraries) is ignored by git, so it never counts.
refuse_other_tree() {
  local head dirty
  head="$(git rev-parse --verify HEAD 2>/dev/null)" || die "a production build starts only from a git checkout"
  [[ ${EXPO_PUBLIC_SYLO_RELEASE:-} == "${head}" ]] || die "EXPO_PUBLIC_SYLO_RELEASE must be the full id of the commit checked out (${head})"
  dirty="$(git status --porcelain)" || die "git could not say whether the tree is clean"
  [[ -z ${dirty} ]] || die "a production build starts only from a clean tree; changed or untracked: $(printf '%s' "${dirty}" | head -n 5 | tr '\n' ' ')"
}

# Expo reads .env.local, .env.production and .env.production.local too as it bundles, each over .env, and EAS's upload would carry them: a
# production build starts with none of them here.
refuse_stray_env_files() {
  local stray=()
  shopt -s nullglob
  stray=(.env.*)
  shopt -u nullglob
  ((${#stray[@]} == 0)) || die "a production build starts with no other env file in apps/app, which would outrank .env: remove ${stray[*]}"
}

# Production's store build: production's environment by its profile, updates off (app.config.ts), and no setting from this environment but the
# commit and production's DSN. It is told from every other build by the command line alone, and shares none of staging's settings.
production_build() {
  local platform="$1"
  [[ ${platform} == android || ${platform} == ios ]] || die "the platform is android or ios"
  [[ ${PLAY_SUBMIT:-false} =~ ^(true|false)$ ]] || die "PLAY_SUBMIT is true or false"
  refuse_other_settings
  [[ ${EXPO_PUBLIC_SYLO_RELEASE:-} =~ ^[0-9a-f]{40}$ ]] || die "EXPO_PUBLIC_SYLO_RELEASE must be the commit the build is from"
  [[ -z ${EXPO_PUBLIC_GLITCHTIP_DSN:-} || ${EXPO_PUBLIC_GLITCHTIP_DSN} =~ ${PRODUCTION_DSN} ]] || die "EXPO_PUBLIC_GLITCHTIP_DSN must be production's own, or empty"
  refuse_stray_env_files
  take_swap_lock
  refuse_other_tree
  [[ -n ${EXPO_PUBLIC_GLITCHTIP_DSN:-} ]] || say "The production build for ${platform} reports no errors: EXPO_PUBLIC_GLITCHTIP_DSN is empty." warning
  check_libraries "${platform}"
  export SYLO_APP_PROFILE=production EXPO_PUBLIC_SYLO_ENV=production EXPO_PUBLIC_SYLO_STORE=1
  {
    printf 'EXPO_PUBLIC_SYLO_ENV=production\n'
    [[ -z ${EXPO_PUBLIC_GLITCHTIP_DSN:-} ]] || printf 'EXPO_PUBLIC_GLITCHTIP_DSN=%s\n' "${EXPO_PUBLIC_GLITCHTIP_DSN}"
    printf 'EXPO_PUBLIC_SYLO_RELEASE=%s\n' "${EXPO_PUBLIC_SYLO_RELEASE}"
    printf 'EXPO_PUBLIC_SYLO_BUILD_PROFILE=production\n'
  } >.env
  use_production_config
  log "Starting the production build for ${platform}."
  numbered_build "${platform}" production
}

build() {
  local platform="$1" profile="${2:-staging}"
  [[ ${platform} == android || ${platform} == ios ]] || die "the platform is android or ios"
  [[ ${profile} == staging || ${profile} == review || (${profile} == testflight && ${platform} == ios) || (${profile} == play && ${platform} == android) ]] ||
    die "the profile is staging, review, testflight for ios or play for android"
  [[ ${PLAY_SUBMIT:-false} =~ ^(true|false)$ ]] || die "PLAY_SUBMIT is true or false"
  has_libraries "${platform}" || die "the crypto core's ${platform} libraries aren't in crypto/mobile: tools/ci/rust.sh mobile ${platform} release"
  # A store build holds staging's and production's key page origins only, whatever the environment says: never an owner's dev origin left by a swapped build.
  local libs
  mapfile -t libs < <(library_files "${platform}" | sort -u)
  "$(dirname -- "${BASH_SOURCE[0]}")/../../../tools/ci/key-origins.sh" --store "${libs[@]}" || die "a crypto library holds a key page origin a store build may not carry"
  {
    settings
    printf 'EXPO_PUBLIC_SYLO_BUILD_PROFILE=%s\n' "${profile}"
  } >.env
  log "Starting the ${profile} build for ${platform}."
  case ${profile} in
    testflight) eas build --non-interactive --no-wait --platform ios --profile testflight --auto-submit-with-profile testflight ;;
    play)
      if [[ ${PLAY_SUBMIT:-false} == true ]]; then
        eas build --non-interactive --no-wait --platform android --profile play --auto-submit-with-profile play
      else
        log "PLAY_SUBMIT isn't true, so the build isn't submitted: upload its .aab in Play Console."
        eas build --non-interactive --no-wait --platform android --profile play
      fi
      ;;
    review) numbered_build "${platform}" review ;;
    *) eas build --non-interactive --no-wait --profile "${profile}" --platform "${platform}" ;;
  esac
}

main() {
  : "${EXPO_TOKEN:?}"
  [[ ${EAS_CLI_VERSION:?} =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "EAS_CLI_VERSION must be an exact version"
  # Before anything of staging's below is read or exported: a production build takes none of it.
  if [[ ${1:-} == build && ${3:-} == production ]]; then
    production_build "${2:-}"
    return
  fi
  # Without it a staging build has no backend to sign in at; the setting must not contain anything a .env line would break on.
  [[ ${EXPO_PUBLIC_API_URL:-} =~ ^https://[^[:space:]#]+$ ]] || die "EXPO_PUBLIC_API_URL must be staging's backend, an https:// address"
  [[ ${EXPO_PUBLIC_GLITCHTIP_DSN:-} =~ ^[^[:space:]#]*$ ]] || die "EXPO_PUBLIC_GLITCHTIP_DSN can't hold spaces or #"
  export SYLO_APP_PROFILE="${SYLO_ENV}" EXPO_PUBLIC_SYLO_ENV="${SYLO_ENV}"
  case ${1:-} in
    update) update "${2:-}" ;;
    due) due "${@:2}" ;;
    build) build "${2:-}" "${3:-}" ;;
    *) die "usage: scripts/eas-ship.sh update [review] | due <testflight|play|staging>... | build <android|ios> [testflight|play|review|production]" ;;
  esac
}

if [[ ${BASH_SOURCE[0]} == "${0}" ]]; then main "$@"; fi
