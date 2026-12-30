#!/usr/bin/env bash
# The fast gate to run before every push: what CI's `static` and `gitleaks` jobs would fail on, for just what this branch changed, in about two minutes.
#
#   scripts/prepush.sh            check this branch against origin/dev (fetches it first)
#   scripts/prepush.sh --full     typecheck the whole repo (pnpm typecheck) instead of the changed projects
#   scripts/prepush.sh --plan     print what would run for the changed files (one per line on stdin, or PREPUSH_FILES), run nothing
#   scripts/prepush.sh --no-tests skip the tests step: for emergencies only (a red dev is what it exists to stop); the other steps still run
#
# What runs, on the files changed since the branch left origin/dev (commits, staged and unstaged changes, untracked files):
#   typecheck  tsc -b for each TypeScript project a changed file sits in (and its tsconfig.test.json), the apps/extension project included,
#              and for each workspace package depending on one of them, however indirectly (tools/src/prepush-tests.ts dependents, the graph
#              `pnpm test:changed` walks; a project importing another's files by relative path declares it a `workspace:` dependency, so the graph has the edge): a change to a package's types fails a package importing it, which CI's whole-repo tsc -b would catch
#   biome      biome ci --error-on-warnings on the changed files that exist, the repo's own rules and plugins
#   copy lint  tools/src/lint-copy.ts, the whole-repo copy rules (the dependency allowlist, deps:check, reads crates.io and stays CI's)
#   gitleaks   tools/ci/gitleaks.sh on the branch's commits and their squash, as CI scans a pull request (commit first: it reads commits)
#   protocol   the protocol-raise test (apps/edge/src/protocol-raise.test.ts, workerd), when a protocol file changed
#   aliases    tools/src/edge-aliases.test.ts, when a Worker's source or wrangler.jsonc changed: a subpath import with no wrangler alias fails a deploy only
#   scrubber   tools/src/oss/repo-change.test.ts, when a file under a folder the public copy takes changed (apps, packages, crypto, tools, docs but
#              docs/plan, scripts, assets, patches): the change may add nothing to what the copy-out's scrubber finds, as the gate's checks job judges it
#   desktop    rustfmt, Clippy (-D warnings) and the `--lib` tests in release for the desktop app, and its Clippy for Windows (llvm-mingw, ~0.9 GB once in
#              ~/.cache/sylo), as `tools/ci/rust.sh desktop lint` runs them (also a step of the gate's checks job on a
#              pull request into dev), when a file of apps/desktop/src-tauri, a crypto crate it links or tools/ci/rust.sh changed; its first run compiles
#              the app's crates (a few minutes). Skipped with a message when rustup or cargo isn't installed (brew install rustup, then
#              `rustup toolchain install` in apps/desktop/src-tauri)
#   extension  tools/src/extension-release.ts check-bump from the merge base to HEAD, as the gate runs it on the pull request, when a file under apps/extension/ changed:
#              a change to what the Web Store build ships needs the manifest's version raised once that version is published. It asks GitHub for the
#              version's tags with GH_TOKEN, or `gh auth token`; with neither, or when GitHub gives no answer, it is skipped with a message and
#              the pull request's gate still runs it
#   tests      the Vitest projects the branch touched and those depending on them, as `pnpm test:changed` selects them (tools/src/prepush-tests.ts; none for
#              docs alone; the `tools` project only for a change under tools/), and in them only the test files that changed or import a changed file
#              (Vitest's --changed: the app's project alone is eight minutes), and `cargo test --lib` for each crypto crate whose files changed. A project that loads the crypto module builds it first
#              when this checkout has none for the crate's current sources (cached by their hash under ~/.cache/sylo-prepush; the build is the test build
#              of tools/ci/rust.sh wasm without its gates). The desktop app's Rust tests are the desktop step's.
# The steps run side by side; every failure is reported and the exit status is 1 if any step failed, 0 when all passed.
# Not here: the full test suite (the nightly's), the Rust job, the bundle budget, deps:check. `pnpm check` and `pnpm test:changed` cover those.
#
# Node: the repo pins its major version in .nvmrc, and pnpm refuses to run under another (ERR_PNPM_UNSUPPORTED_ENGINE). When the node on PATH is
# another major, the script runs itself again under `mise exec node@<major> --` if mise is installed, else stops at once saying which node it needs.
#
# Where the heavy steps run: typecheck, tests, protocol, aliases and scrubber run on a Hyperfleet CI box (tools/src/prepush-remote.mjs ships the merge base's tree
# and the changed files, and runs this same script there with PREPUSH_ONLY), so the Mac only runs the cheap steps. With no slot or no capacity within 30 s, or
# when the remote cannot run them, they run here as before. PREPUSH_REMOTE=off keeps everything local.
#
# Environment: PREPUSH_REMOTE (off: run every step here; the remote's own run sets it), PREPUSH_ONLY (comma list of steps to run: typecheck, biome, copy lint,
# overlay, gitleaks, protocol, aliases, scrubber, tests, desktop lint, extension version), PREPUSH_BASE (default origin/dev), PREPUSH_NO_FETCH=1 (skip the fetch), PREPUSH_PNPM (the pnpm to run, for tests),
# PREPUSH_WASM (a built crypto/wasm/dist/wasm/sylo_crypto.wasm for the protocol test when this checkout has none),
# PREPUSH_NO_TESTS=1 (as --no-tests), PREPUSH_WASM_CACHE (where built crypto modules are kept), PREPUSH_WASM_CURRENT=1 (the crypto module in place is
# the build of these sources: dev-gate.yml restored it from a cache keyed by the whole crypto/ tree, or built it, so it is not built again here),
# PREPUSH_UNDER_BASH (set by the script itself when it runs again under a newer bash, so it cannot loop),
# PREPUSH_UNDER_MISE (set by the script itself on the second run, so a mise without that node cannot loop).
set -Eeuo pipefail
unset CDPATH

# macOS ships bash 3.2 and a git hook runs with whatever bash is first on PATH: run again under a bash 4.4 or later when this one is older (Homebrew's).
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)) && [[ -z ${PREPUSH_UNDER_BASH:-} ]]; then
  for newer in /opt/homebrew/bin/bash /usr/local/bin/bash "$(command -v bash 2>/dev/null || true)"; do
    if [[ -x ${newer} ]] && "${newer}" -c '((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 404))' 2>/dev/null; then
      PREPUSH_UNDER_BASH=1 exec "${newer}" "${BASH_SOURCE[0]}" "$@"
    fi
  done
fi

log() { printf '%s\n' "$*" >&2; }
die() {
  log "prepush: $*"
  exit 2
}

# PREPUSH_ONLY: a comma list of the steps to run (the remote's run asks for the heavy ones); unset runs them all.
only_has() { [[ -z ${PREPUSH_ONLY:-} || ",${PREPUSH_ONLY}," == *",$1,"* ]]; }

mode=run
no_tests="${PREPUSH_NO_TESTS:-}"
for arg in "$@"; do
  case ${arg} in
    --full) mode=full ;;
    --plan) mode=plan ;;
    --no-tests) no_tests=1 ;;
    -h | --help)
      sed -n '2,/^set -Eeuo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//' >&2
      exit 0
      ;;
    *) die "unknown option ${arg} (--full, --plan, --no-tests, --help)" ;;
  esac
done

self="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/$(basename -- "${BASH_SOURCE[0]}")"
root="$(git rev-parse --show-toplevel)" || die "not in a git checkout"
cd -- "${root}"
base_ref="${PREPUSH_BASE:-origin/dev}"
pnpm_bin="${PREPUSH_PNPM:-pnpm}"

# --- node ------------------------------------------------------------------------------------------------------------------------------------
# Every step below runs through pnpm, which checks the engine. A plan runs none of them, so it needs no node (it lists the tests only when node can).
if [[ ${mode} != plan && -f .nvmrc ]]; then
  want="$(tr -d '[:space:]' <.nvmrc)"
  want="${want#v}"
  have="$(node --version 2>/dev/null || true)"
  have="${have#v}"
  if [[ ${have%%.*} != "${want%%.*}" ]]; then
    if [[ -z ${PREPUSH_UNDER_MISE:-} ]] && command -v mise >/dev/null 2>&1; then
      log "prepush: node ${have:-missing} on PATH, this repo needs ${want%%.*}.x (.nvmrc): running again under mise"
      PREPUSH_UNDER_MISE=1 exec mise exec "node@${want%%.*}" -- bash "${self}" "$@"
    fi
    die "needs node ${want%%.*}.x (.nvmrc says ${want}) but node on PATH is ${have:-missing}: run it under that node (mise exec node@${want%%.*} -- scripts/prepush.sh)"
  fi
fi

# --- what changed ---------------------------------------------------------------------------------------------------------------------------
# files_all: every changed path (a deleted file still changes its project); files_live: the ones that exist, which is all Biome can read.
merge_base="${base_ref}"
if [[ ${mode} == plan && -z ${PREPUSH_FILES:-} ]]; then
  files_all="$(cat)"
elif [[ -n ${PREPUSH_FILES:-} ]]; then
  files_all="${PREPUSH_FILES}"
else
  if [[ ${PREPUSH_NO_FETCH:-} != 1 ]]; then
    git fetch --quiet origin dev 2>/dev/null || log "prepush: could not fetch origin/dev; comparing with the copy of it this checkout has"
  fi
  git rev-parse --verify --quiet "${base_ref}^{commit}" >/dev/null || die "${base_ref} is not a commit here"
  merge_base="$(git merge-base "${base_ref}" HEAD)" || die "no merge base between ${base_ref} and HEAD"
  # core.quotePath=false: a name with non-ASCII letters comes back as it is, not as a quoted "\303\251" escape no file matches
  files_all="$( (git -c core.quotePath=false diff --name-only --no-renames "${merge_base}" && git -c core.quotePath=false ls-files --others --exclude-standard) | sort -u)"
fi
files_all="$(printf '%s\n' "${files_all}" | sed '/^$/d')"
files_live=""
while IFS= read -r f; do
  if [[ -n ${f} && ( ${mode} == plan || -f ${f} ) ]]; then files_live+="${f}"$'\n'; fi
done <<<"${files_all}"
files_live="$(printf '%s' "${files_live}" | sed '/^$/d')"

if [[ -z ${files_all} ]]; then
  log "prepush: nothing changed against ${base_ref}; nothing to check"
  exit 0
fi

# tools/src/prepush-tests.ts <mode> (the changed paths on stdin): its output in helper_out; when it fails, what it said on stderr in helper_err.
helper_out=""
helper_err=""
helper() {
  local errf rc=0
  errf="$(mktemp)" || { helper_err="mktemp failed"; return 1; }
  helper_out="$(node tools/src/prepush-tests.ts "$@" 2>"${errf}")" || rc=$?
  helper_err="$(head -c 1500 "${errf}")"
  rm -f -- "${errf}"
  [[ ${rc} == 0 ]] || helper_err="${helper_err:-exited with status ${rc} and no message}"
  return "${rc}"
}
tsc_unknown_why=""
test_unknown_why=""

# --- which TypeScript projects ---------------------------------------------------------------------------------------------------------------
# A changed file belongs to the nearest folder above it that has a tsconfig.json. Of that folder's tsconfig*.json, those the root tsconfig.json
# lists are built with `tsc -b` (that lists the per-package test configs too); apps/extension is typechecked by path, as `pnpm typecheck` does.
# The root's own tsconfig files move every project: the whole repo is typechecked.
root_refs="$(grep -o '"path": *"[^"]*"' tsconfig.json | sed 's/.*"path": *"\([^"]*\)"/\1/')"
tsc_all=0
tsc_targets=""
tsc_dirs=""
add_target() { case $'\n'"${tsc_targets}" in *$'\n'"$1"$'\n'*) ;; *) tsc_targets+="$1"$'\n' ;; esac; }
add_project() { # add_project <folder>: the tsc targets of the project in that folder
  local dir=$1 ref
  if [[ ${dir} == apps/extension ]]; then
    add_target "-p apps/extension"
    return 0
  fi
  if [[ ${mode} == plan ]]; then
    add_target "-b ${dir}"
    return 0
  fi
  while IFS= read -r ref; do
    [[ -n ${ref} ]] || continue
    case ${ref} in "${dir}" | "${dir}"/tsconfig*.json) add_target "-b ${ref}" ;; esac
  done <<<"${root_refs}"
}
while IFS= read -r f; do
  [[ -n ${f} ]] || continue
  case ${f} in
    tsconfig.base.json | tsconfig.json) tsc_all=1 ;;
  esac
  case ${f} in *.ts | *.tsx | *.mts | *.cts | */tsconfig*.json | */package.json) ;; *) continue ;; esac
  if [[ ${mode} == plan ]]; then
    # a plan has no changed files to look at: the project folder is the first two path segments (apps/edge, packages/protocol)
    case ${f} in
      apps/* | packages/* | crypto/*) dir="$(printf '%s' "${f}" | cut -d/ -f1-2)" ;;
      tools/*)
        # tools/chat is a project of its own; any other path under tools/ is the tools project's
        dir="$(dirname -- "${f}")"
        while [[ ${dir} != tools && ! -f ${dir}/tsconfig.json ]]; do dir="$(dirname -- "${dir}")"; done
        ;;
      *) dir=. ;;
    esac
  else
    dir="$(dirname -- "${f}")"
    while [[ ${dir} != . && ! -f ${dir}/tsconfig.json ]]; do dir="$(dirname -- "${dir}")"; done
  fi
  [[ ${dir} != . ]] || continue
  case $'\n'"${tsc_dirs}" in *$'\n'"${dir}"$'\n'*) ;; *) tsc_dirs+="${dir}"$'\n' ;; esac
  add_project "${dir}"
done <<<"${files_all}"
# What depends on a changed project, by the workspace's package graph (the one test:changed walks): a protocol change reaches most of the repo, as in CI.
tsc_dependents_unknown=0
if ((!tsc_all)) && [[ -n ${tsc_dirs} && -f tools/src/prepush-tests.ts ]]; then
  if helper dependents <<<"${tsc_dirs}"; then
    while IFS= read -r dir; do
      [[ -z ${dir} ]] || add_project "${dir}"
    done <<<"${helper_out}"
  else
    [[ ${mode} == plan ]] || die "could not work out which projects depend on the changed ones (node tools/src/prepush-tests.ts dependents failed): ${helper_err}"
    tsc_dependents_unknown=1
    tsc_unknown_why="${helper_err}"
  fi
fi

# --- which other steps -----------------------------------------------------------------------------------------------------------------------
# The protocol files: the wire contract's package and its spec, the edge Worker's server minor (sylo.ts) and the test itself.
protocol_changed=0
if grep -Eq '^(packages/protocol/|docs/specs/client-protocol/|apps/edge/src/sylo\.ts$|apps/edge/src/protocol-raise\.test\.ts$)' <<<"${files_all}"; then protocol_changed=1; fi
aliases_changed=0
if grep -Eq '^(apps/(edge|keyrelease)/(src/|wrangler\.jsonc$)|tools/src/edge-aliases\.test\.ts$)' <<<"${files_all}"; then aliases_changed=1; fi
# The folders the public copy takes (OSS_ROOTS in tools/src/oss/paths.ts) but the internal plans: otherwise a new finding first shows in CI.
scrub_changed=0
while IFS= read -r f; do
  case ${f} in
    docs/plan/*) ;;
    apps/* | packages/* | crypto/* | tools/* | docs/* | scripts/* | assets/* | patches/*) scrub_changed=1 ;;
  esac
done <<<"${files_all}"
# The desktop app's workspace, the crypto crates it links (tools/src/ci/changes.ts, DESKTOP_LINT_INPUTS) and the script that lints it.
desktop_changed=0
if grep -Eq '^(apps/desktop/src-tauri/|crypto/(core|native|wasm)/(Cargo\.toml$|src/)|crypto/(Cargo\.toml|rustfmt\.toml)$|tools/ci/rust\.sh$)' <<<"${files_all}"; then desktop_changed=1; fi
# The Code wire (the Mac host's code and hands modules, the edge's remote relay, the host protocol, the app's remote and code apps): auto-land asks for the passing `pnpm code:e2e`
# comment on the head (docs/ops/ci.md). Prepush only says so; the run takes minutes and needs the dev environment, so it is not a step here.
# The Chrome extension (docs/ops/extension-release.md, "The check that asks for a bump"): the tool itself decides which of its files the store build ships.
extension_changed=0
if grep -Eq '^apps/extension/' <<<"${files_all}"; then extension_changed=1; fi
code_wire_changed=0
if grep -Eq '^(apps/desktop/src-tauri/(.*/)?code/|apps/desktop/src-tauri/src/hands/|apps/edge/src/remote[^/]*\.ts$|packages/protocol/src/host/|apps/app/src/apps/(remote|code)/)' <<<"${files_all}"; then code_wire_changed=1; fi
biome_count=0
biome_list=""
while IFS= read -r f; do
  [[ -n ${f} ]] || continue
  case ${f} in *.ts | *.tsx | *.js | *.jsx | *.mjs | *.cjs | *.mts | *.cts | *.json | *.jsonc | *.css | *.html | *.grit) biome_list+="${f}"$'\n'; biome_count=$((biome_count + 1)) ;; esac
done <<<"${files_live}"

# The tests: tools/src/prepush-tests.ts reads the changed paths and says which Vitest projects, whether they need the crypto module, which crates.
test_projects=""
test_wasm=0
test_crates=""
test_unknown=0
if [[ ${no_tests} != 1 && -f tools/src/prepush-tests.ts ]]; then
  if helper plan <<<"${files_all}"; then
    test_plan="${helper_out}"
  else
    [[ ${mode} == plan ]] || die "could not work out which tests to run (node tools/src/prepush-tests.ts plan failed): ${helper_err}"
    test_plan=""
    test_unknown=1
    test_unknown_why="${helper_err}"
  fi
  while IFS=$'\t' read -r kind value; do
    case ${kind} in
      project) test_projects+="${value}"$'\n' ;;
      wasm) test_wasm="${value}" ;;
      crate) test_crates+="${value}"$'\n' ;;
    esac
  done <<<"${test_plan}"
fi

if [[ ${mode} == plan ]]; then
  if ((tsc_all)); then echo "typecheck: whole repo"; fi
  while IFS= read -r t; do [[ -z ${t} ]] || echo "typecheck: tsc ${t}"; done <<<"${tsc_targets}"
  if ((tsc_dependents_unknown)); then echo "typecheck: the projects depending on these not listed (node tools/src/prepush-tests.ts dependents failed: ${tsc_unknown_why%%$'\n'*})"; fi
  echo "biome: ${biome_count} file(s)"
  echo "copy lint: yes"
  echo "overlay: yes"
  echo "gitleaks: yes"
  if ((protocol_changed)); then echo "protocol: yes"; else echo "protocol: no"; fi
  if ((aliases_changed)); then echo "aliases: yes"; else echo "aliases: no"; fi
  if ((scrub_changed)); then echo "scrubber: yes"; else echo "scrubber: no"; fi
  if ((desktop_changed)); then echo "desktop lint: yes"; else echo "desktop lint: no"; fi
  if ((extension_changed)); then echo "extension version: yes"; else echo "extension version: no"; fi
  if ((code_wire_changed)); then echo "code e2e: required before auto-land (pnpm code:e2e)"; else echo "code e2e: not needed"; fi
  if [[ ${no_tests} == 1 ]]; then echo "tests: skipped (--no-tests)"; fi
  while IFS= read -r t; do [[ -z ${t} ]] || echo "tests: vitest project ${t}"; done <<<"${test_projects}"
  while IFS= read -r t; do [[ -z ${t} ]] || echo "tests: cargo test -p ${t} --lib"; done <<<"${test_crates}"
  if ((test_unknown)); then echo "tests: not listed (node tools/src/prepush-tests.ts plan failed: ${test_unknown_why%%$'\n'*})"
  elif [[ -z ${test_projects}${test_crates} && ${no_tests} != 1 ]]; then echo "tests: none"; fi
  exit 0
fi
if [[ ${mode} == full ]]; then tsc_all=1; fi

# --- run -------------------------------------------------------------------------------------------------------------------------------------
tmp="$(mktemp -d)" || die "mktemp failed"
trap 'rm -rf -- "${tmp}"' EXIT
steps=()
start_step() { # start_step <name> <command...>: runs in the background, output to ${tmp}/<name>.log, status to ${tmp}/<name>.rc
  local name=$1
  shift
  steps+=("${name}")
  ( t0=${SECONDS}; rc=0; "$@" >"${tmp}/${name}.log" 2>&1 || rc=$?; echo "${rc}" >"${tmp}/${name}.rc"; echo "$((SECONDS - t0))" >"${tmp}/${name}.secs" ) &
}

# Every heavy command goes through the machine's build slots (tools/src/heavy-slots.ts), so a dozen agents pushing at once do not load the Mac past what it can run:
# it waits for a free slot and says who holds the others. SYLO_HEAVY_OFF=1 runs the command directly.
heavy() { # heavy <label> <command...>
  local label=$1
  shift
  if [[ ${SYLO_HEAVY_OFF:-} == 1 || ! -f "${root}/tools/src/heavy-slots.ts" ]]; then "$@"; else node "${root}/tools/src/heavy-slots.ts" run "prepush ${label}" -- "$@"; fi
}

# tsc runs out of node's default heap on the app (apps/app/tsconfig.ui.json), so the app's projects and the whole repo get a larger one. A
# NODE_OPTIONS of the caller's own is kept after it, so a heap set there still wins.
app_heap() { echo "NODE_OPTIONS=--max-old-space-size=14000${NODE_OPTIONS:+ ${NODE_OPTIONS}}"; }

run_tsc() {
  local rc=0 t
  if ((tsc_all)); then
    heavy "tsc whole repo" env "$(app_heap)" "${pnpm_bin}" typecheck || rc=1
    return "${rc}"
  fi
  while IFS= read -r t; do
    [[ -n ${t} ]] || continue
    echo "+ tsc ${t}"
    # shellcheck disable=SC2086 # a target is "-b dir" or "-p dir"
    case ${t} in
      "-b apps/app" | "-b apps/app/"*) heavy "tsc ${t}" env "$(app_heap)" "${pnpm_bin}" exec tsc ${t} || rc=1 ;;
      *) heavy "tsc ${t}" "${pnpm_bin}" exec tsc ${t} || rc=1 ;;
    esac
  done <<<"${tsc_targets}"
  return "${rc}"
}

run_biome() {
  [[ ${biome_count} -gt 0 ]] || { echo "no file Biome reads changed"; return 0; }
  printf '%s' "${biome_list}" | tr '\n' '\0' | xargs -0 "${pnpm_bin}" exec biome ci --error-on-warnings --colors=off --no-errors-on-unmatched --files-ignore-unknown=true
}

run_copy() {
  "${pnpm_bin}" lint:copy
}

# The Locked e2e rig patches product files while it runs and marks each patch; a marker left in the tree (a killed run) or in a commit must never be pushed.
run_overlay() {
  local hits
  hits="$(git grep -n -I 'SYLO-E2E-OVERLAY' -- apps packages ':!apps/keys/e2e' ':!scripts' || true)"
  hits+="$(git grep -n -I 'SYLO-E2E-OVERLAY' HEAD -- apps packages ':!apps/keys/e2e' || true)"
  if [[ -n ${hits} ]]; then
    echo "the Locked e2e rig's overlay is still in the tree or in a commit (restore the files: git checkout -- <file>):"
    echo "${hits}"
    return 1
  fi
}

# tools/ci/gitleaks.sh needs bash 4.4 (macOS ships 3.2) and GNU sha256sum --check (macOS's has no --check): find the first, shim the second.
run_gitleaks() {
  local head base gl_bash="" b shim
  head="$(git rev-parse HEAD)"
  base="$(git merge-base "${base_ref}" HEAD)"
  if [[ ${head} == "${base}" ]]; then
    echo "no commit on this branch yet: nothing for gitleaks to scan (it reads commits; commit first)"
    return 0
  fi
  for b in bash /opt/homebrew/bin/bash /usr/local/bin/bash; do
    if command -v "${b}" >/dev/null 2>&1 && "${b}" -c '((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 404))' 2>/dev/null; then
      gl_bash="$(command -v "${b}")"
      break
    fi
  done
  [[ -n ${gl_bash} ]] || { echo "gitleaks needs bash 4.4 or later (brew install bash)"; return 1; }
  if ! sha256sum --version 2>&1 | grep -q GNU; then
    shim="${tmp}/shim"
    mkdir -p "${shim}"
    printf '#!/bin/sh\nexec shasum -a 256 -c -s\n' >"${shim}/sha256sum"
    chmod +x "${shim}/sha256sum"
    export PATH="${shim}:${PATH}"
  fi
  BASE_SHA="${base}" HEAD_SHA="${head}" "${gl_bash}" tools/ci/gitleaks.sh
}

run_protocol() {
  SYLO_TESTS=pull-request heavy "vitest protocol" "${pnpm_bin}" exec vitest run --project "edge (workerd)" apps/edge/src/protocol-raise.test.ts
}

# The crypto modules the tests load (crypto/wasm/dist/wasm/sylo_crypto.wasm, the Workers' release module, and sylo_crypto_key_page.wasm, the key
# page's), for the crypto sources this checkout has now. They are kept under a hash of them, so a branch that leaves crypto alone builds them once
# per machine. The builds are tools/ci/rust.sh's (build_wasm) without the crate gates, whose deny, vet and release-guard checks are CI's; a
# module built here only feeds these tests and is never shipped.
sha256_of() {
  if sha256sum --version 2>&1 | grep -q GNU; then sha256sum
  elif command -v gsha256sum >/dev/null 2>&1; then gsha256sum
  else shasum -a 256; fi
}
ensure_wasm() {
  local wasm=crypto/wasm/dist/wasm/sylo_crypto.wasm key_page=crypto/wasm/dist/wasm/sylo_crypto_key_page.wasm key cache cached cached_key_page flags main_tree
  key="$( (cd crypto && git ls-files -z core wasm/src wasm/Cargo.toml Cargo.toml Cargo.lock rust-toolchain.toml | sort -z | xargs -0 cat) | sha256_of | cut -c1-16)"
  cache="${PREPUSH_WASM_CACHE:-${XDG_CACHE_HOME:-${HOME}/.cache}/sylo-prepush}"
  cached="${cache}/sylo_crypto-${key}.wasm"
  cached_key_page="${cache}/sylo_crypto_key_page-${key}.wasm"
  if [[ -s ${wasm} && -s ${key_page} && -f ${wasm}.key && "$(cat "${wasm}.key")" == "${key}" ]]; then
    echo "crypto module current (${key})"
    return 0
  fi
  if [[ ${PREPUSH_WASM_CURRENT:-} == 1 && -s ${wasm} ]]; then
    echo "${key}" >"${wasm}.key" && echo "crypto module current: CI restored or built it for these sources (${key})" && return 0
  fi
  mkdir -p "$(dirname -- "${wasm}")" "${cache}"
  if [[ -s ${cached} && -s ${cached_key_page} ]]; then
    cp -- "${cached}" "${wasm}" && cp -- "${cached_key_page}" "${key_page}" && echo "${key}" >"${wasm}.key" &&
      echo "crypto module from the cache (${key})" && return 0
  fi
  if [[ -n ${PREPUSH_WASM:-} && -s ${PREPUSH_WASM} ]]; then
    cp -- "${PREPUSH_WASM}" "${wasm}" && echo "using PREPUSH_WASM (${PREPUSH_WASM}), not checked against these sources" && return 0
  fi
  if ! command -v cargo >/dev/null 2>&1; then
    main_tree="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
    if [[ -n ${main_tree} && -s ${main_tree}/${wasm} ]]; then
      echo "no cargo: using the crypto module built in ${main_tree}, not checked against these sources"
      cp -- "${main_tree}/${wasm}" "${wasm}" || return 1
      if [[ -s ${main_tree}/${key_page} ]]; then cp -- "${main_tree}/${key_page}" "${key_page}"; fi
      return 0
    fi
    echo "missing ${wasm}, which the tests load: build it with rustup (brew install rustup; prepush then builds it) or set PREPUSH_WASM to a built copy of sylo_crypto.wasm"
    return 1
  fi
  echo "building the crypto module (${key}; a few minutes the first time on these sources)"
  flags="$(printf '%s\x1f%s' "--remap-path-prefix=${root}=sylo" "--remap-path-prefix=${CARGO_HOME:-${HOME}/.cargo}=cargo-home")"
  # The Workers' release module (the `workers` feature), then the key page's (none), each copied out before the next build writes the same file.
  (
    cd crypto
    heavy "cargo crypto module" env -u RUSTC_WRAPPER -u RUSTC_WORKSPACE_WRAPPER CARGO_ENCODED_RUSTFLAGS="${flags}" cargo rustc --locked -p sylo-crypto-wasm --target wasm32-unknown-unknown \
      --profile wasm --crate-type cdylib --features workers -- -C link-arg=-zstack-size=131072
  ) || return 1
  cp -- crypto/target/wasm32-unknown-unknown/wasm/sylo_crypto_wasm.wasm "${wasm}" || return 1
  (
    cd crypto
    heavy "cargo crypto key page module" env -u RUSTC_WRAPPER -u RUSTC_WORKSPACE_WRAPPER CARGO_ENCODED_RUSTFLAGS="${flags}" cargo rustc --locked \
      -p sylo-crypto-wasm --target wasm32-unknown-unknown --profile wasm --crate-type cdylib -- -C link-arg=-zstack-size=131072
  ) || return 1
  cp -- crypto/target/wasm32-unknown-unknown/wasm/sylo_crypto_wasm.wasm "${key_page}" && cp -- "${wasm}" "${cached}" &&
    cp -- "${key_page}" "${cached_key_page}" && echo "${key}" >"${wasm}.key"
}

run_tests() {
  local rc=0 crate
  if [[ -n ${test_projects} ]]; then
    heavy "vitest" node tools/src/prepush-tests.ts run "${merge_base}" <<<"${files_all}" || rc=1
  fi
  while IFS= read -r crate; do
    [[ -n ${crate} ]] || continue
    echo "+ cargo test -p ${crate} --lib"
    (cd crypto && heavy "cargo test ${crate}" env -u RUSTC_WRAPPER -u RUSTC_WORKSPACE_WRAPPER cargo test --locked -p "${crate}" --lib) || rc=1
  done <<<"${test_crates}"
  return "${rc}"
}

run_aliases() {
  heavy "vitest aliases" "${pnpm_bin}" exec vitest run tools/src/edge-aliases.test.ts
}

run_scrubber() {
  heavy "vitest scrubber" "${pnpm_bin}" exec vitest run --project "tools (node)" tools/src/oss/repo-change.test.ts
}

run_desktop_lint() {
  local b rs_bash=""
  for b in bash /opt/homebrew/bin/bash /usr/local/bin/bash; do
    if command -v "${b}" >/dev/null 2>&1 && "${b}" -c '((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 404))' 2>/dev/null; then
      rs_bash="$(command -v "${b}")"
      break
    fi
  done
  [[ -n ${rs_bash} ]] || { echo "the desktop lint needs bash 4.4 or later (brew install bash)"; return 1; }
  # rust.sh refuses a compiler wrapper in the environment (a sccache-style RUSTC_WRAPPER changes what the lint sees), so it runs without one.
  # Its own tools call `bash` by name, so the 4.4+ one leads PATH too.
  heavy "cargo desktop lint" env -u RUSTC_WRAPPER -u RUSTC_WORKSPACE_WRAPPER PATH="$(dirname -- "${rs_bash}"):${PATH}" "${rs_bash}" tools/ci/rust.sh desktop lint
}

# The gate runs the same check on the pull request (gate.yml); here it reads the committed branch, so commit first, as for gitleaks. Exit 3 is GitHub giving
# no answer on a tag, not a verdict: the step is skipped, as with no login, and a change that needs a bump still fails it.
run_extension_version() {
  local rc=0
  GH_TOKEN="${extension_token}" GITHUB_REPOSITORY="${extension_repo}" node tools/src/extension-release.ts check-bump "${merge_base}" HEAD || rc=$?
  if [[ ${rc} == 3 ]]; then
    echo "GitHub unreachable" >"${tmp}/extension version.skipped"
    return 0
  fi
  return "${rc}"
}

# The steps the remote takes over: the heavy ones. The cheap ones stay here whatever happens.
remote_steps=""
add_remote() { remote_steps+="${remote_steps:+,}$1"; }
if only_has typecheck; then add_remote typecheck; fi
if only_has protocol && ((protocol_changed)); then add_remote protocol; fi
if only_has aliases && ((aliases_changed)); then add_remote aliases; fi
if only_has scrubber && ((scrub_changed)); then add_remote scrubber; fi
if only_has tests && [[ ${no_tests} != 1 && ( -n ${test_projects} || -n ${test_crates} ) ]]; then add_remote tests; fi

# Heavy steps here: the crypto module comes first for what loads it (the protocol test, the tests of a project that depends on it).
start_heavy_local() {
  local need_wasm=0 wasm_ok=1 t0
  if only_has typecheck; then start_step typecheck run_tsc; fi
  if only_has protocol && ((protocol_changed)); then need_wasm=1; fi
  if only_has tests && ((test_wasm)) && [[ -n ${test_projects} ]]; then need_wasm=1; fi
  if ((need_wasm)); then
    t0=${SECONDS}
    steps+=("crypto module")
    if ensure_wasm >"${tmp}/crypto module.log" 2>&1; then echo 0 >"${tmp}/crypto module.rc"; else echo 1 >"${tmp}/crypto module.rc"; wasm_ok=0; fi
    echo "$((SECONDS - t0))" >"${tmp}/crypto module.secs"
  fi
  # the workerd test is the heaviest step: it starts with the others, and the machine has the cores for all of them
  if only_has protocol && ((protocol_changed && wasm_ok)); then start_step protocol run_protocol; fi
  if only_has aliases && ((aliases_changed)); then start_step aliases run_aliases; fi
  if only_has scrubber && ((scrub_changed)); then start_step scrubber run_scrubber; fi
  if only_has tests && [[ ${no_tests} != 1 && ${wasm_ok} == 1 && ( -n ${test_projects} || -n ${test_crates} ) ]]; then start_step tests run_tests; fi
}

# The remote: tools/src/prepush-remote.mjs takes a slot (30 s at most), ships the tree and waits for the box's report, which it files as this run's steps.
# It says "remote" in remote.decision when it will run them and "local" when it won't; its exit 3 later means it could not, and they run here then.
remote_pid=""
remote_dir="${tmp}/remote"
if [[ ${PREPUSH_REMOTE:-} != off && -z ${CI:-} && -n ${remote_steps} && -f tools/src/prepush-remote.mjs ]]; then
  mkdir -p "${remote_dir}"
  (printf '%s\n' "${files_all}" | node tools/src/prepush-remote.mjs run --base "${merge_base}" --tmp "${remote_dir}" --steps "${remote_steps}" $( ((tsc_all)) && echo --full ) \
    >"${remote_dir}/client.log" 2>&1; echo "$?" >"${remote_dir}/client.rc") &
  remote_pid=$!
fi

if only_has biome; then start_step biome run_biome; fi
if only_has "copy lint"; then start_step "copy lint" run_copy; fi
if only_has overlay; then start_step overlay run_overlay; fi
if only_has gitleaks; then start_step gitleaks run_gitleaks; fi
# The pinned toolchain, installed here before the desktop lint starts in the background: the crypto module's build (start_heavy_local) and the crates'
# tests run cargo meanwhile, and two rustup installs of one release into one rustup home at once fail on each other's files ("could not rename
# 'downloaded' file"), which failed dev-gate on fine commits and opened reverts of them. crypto/ pins the same release (tools/ci/rust.sh checks it).
if ((desktop_changed)) && only_has "desktop lint"; then
  if command -v rustup >/dev/null 2>&1 && command -v cargo >/dev/null 2>&1; then
    (cd apps/desktop/src-tauri && rustup toolchain install >/dev/null 2>&1 || true)
    start_step "desktop lint" run_desktop_lint
  else
    log "prepush: SKIPPED desktop lint: this branch changes the desktop app but rustup and cargo aren't installed (brew install rustup, then run \`rustup toolchain install\` in apps/desktop/src-tauri). CI's checks job will run it."
  fi
fi

# Cheap, and it needs this machine's GitHub login, so it stays here. The repository is origin's, as GITHUB_REPOSITORY names it in CI.
if ((extension_changed)) && only_has "extension version"; then
  extension_token="${GH_TOKEN:-$(gh auth token 2>/dev/null || true)}"
  extension_repo="${GITHUB_REPOSITORY:-}"
  if [[ -z ${extension_repo} ]]; then
    extension_repo="$( (git remote get-url origin 2>/dev/null || true) | sed -nE 's#^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)([^/]+/[^/]+)$#\2#p' | sed 's/\.git$//')"
  fi
  if [[ -z ${extension_token} || -z ${extension_repo} ]]; then
    log "prepush: SKIPPED extension version: this branch changes apps/extension/ but there is no GH_TOKEN and no \`gh\` login (gh auth login), or origin is not a GitHub remote. The pull request's gate will run it."
  else
    start_step "extension version" run_extension_version
  fi
fi

remote_used=0
if [[ -n ${remote_pid} ]]; then
  for _ in $(seq 1 400); do # 0.1 s each; the client decides within its 30 s slot wait
    [[ -s ${remote_dir}/remote.decision || -f ${remote_dir}/client.rc ]] && break
    sleep 0.1
  done
  if [[ "$(cat "${remote_dir}/remote.decision" 2>/dev/null)" == remote ]]; then remote_used=1; fi
fi
if ((!remote_used)); then
  [[ -z ${remote_pid} ]] || log "prepush: no remote slot: the heavy steps run here"
  start_heavy_local
else
  log "prepush: the heavy steps (${remote_steps}) run on the remote CI box"
fi
wait
if ((remote_used)); then
  wait "${remote_pid}" 2>/dev/null || true
  if [[ "$(cat "${remote_dir}/client.rc" 2>/dev/null || echo 3)" != 0 ]]; then
    cat "${remote_dir}/client.log" >&2 2>/dev/null || true
    start_heavy_local
    wait
  else
    cat "${remote_dir}/client.log" >&2 2>/dev/null || true
    while IFS= read -r s; do
      [[ -n ${s} ]] || continue
      for ext in rc log secs; do cp -- "${remote_dir}/${s}.${ext}" "${tmp}/${s}.${ext}"; done
      steps+=("${s}")
    done <"${remote_dir}/remote.steps"
  fi
fi

failed=()
for s in "${steps[@]}"; do
  rc="$(cat "${tmp}/${s}.rc" 2>/dev/null || echo 1)"
  if [[ ${rc} == 0 && -s "${tmp}/${s}.skipped" ]]; then
    log "prepush: SKIPPED ${s} ($(cat "${tmp}/${s}.skipped")): the pull request's gate will run it"
  elif [[ ${rc} == 0 ]]; then
    log "prepush: ok      ${s} ($(cat "${tmp}/${s}.secs" 2>/dev/null || echo ?)s)"
  else
    log "prepush: FAILED  ${s} ($(cat "${tmp}/${s}.secs" 2>/dev/null || echo ?)s)"
    failed+=("${s}")
  fi
done
for s in ${failed[@]+"${failed[@]}"}; do
  log ""
  log "---- ${s} ----"
  tail -n 60 "${tmp}/${s}.log" >&2
done
if ((${#failed[@]} > 0)); then
  log ""
  log "prepush: FAILED (${failed[*]}). Fix these before you push: CI would fail the same way."
  exit 1
fi
log "prepush: all ${#steps[@]} steps passed. Push once, after this."
if ((code_wire_changed)); then
  log "prepush: this branch changes the Code wire: once it is pushed and ready, run \`pnpm code:e2e\`; auto-land merges it only with its \`Code e2e: PASS <head sha>\` comment."
fi
