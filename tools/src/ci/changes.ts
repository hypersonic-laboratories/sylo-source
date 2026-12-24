import { createHash } from "node:crypto";
import { type Git, runGit } from "../deploy/changes.ts";
import { allowlistBeyondNpm, type Decision, inputsChanged, lockfileClosure, packageName, workspaceLines } from "./inputs.ts";

/**
 * What the desktop job's Mac runs beside its build (desktop-release.yml): a home's picture engine in the workerd a Mac runs, whose answers have to be the same bytes as on every
 * other system. A new version of the library changes the bytes the test names, so it comes through here too.
 */
const HOME_ON_A_MAC: readonly string[] = [
  "apps/edge/src/services/image-sandbox.ts",
  "apps/edge/src/test-image-engine.ts",
  "apps/edge/src/test-image-pictures.ts",
  "apps/home/src/image-engine.test.ts",
  "apps/home/src/image-sandbox/**",
];

/**
 * What a home's runtime bundle is built by beside the edge's code (apps/home's build, which the Mac's app and Windows' setup carry): its build script, the
 * configuration it writes, the deployment table that names its edge there, and its package. A change to these publishes a desktop release, as no computer
 * gets a new bundle otherwise; its tests change no bundle.
 */
const HOME_BUNDLE: readonly string[] = ["apps/home/package.json", "apps/home/src/build.ts", "apps/home/src/config.ts", "packages/protocol/src/deployments.ts"];

/**
 * What CI's rust job checks, as glob paths from the repository's root: a pull request changing none of these, nor what MODULE_TEST_PACKAGES run with through
 * SHARED_INPUTS, skips the job. Beside crypto/, the desktop app's Rust workspace (whose crate gates the job runs too) and the scripts tools/ci/rust.sh runs,
 * the Rust tests read every vector file and both claims files, and the module's tests in Node and workerd import @sylo/vectors and @sylo/protocol's base64url
 * (a repo check follows their imports). The Node pin and the root package.json set the toolchain the job runs, and the change script judges itself. The
 * device-host and home specs' text, the app's release.ts and web document (its canvas colours), the extension's build script (its names, which the app's manifest must accept), the error scrubber and
 * the edge's reporter (which the keeper's scrub is held to), the edge's log (whose lines the agent keeps of the runtime's output) and what builds a home's bundle are
 * here because the desktop jobs, which run after this one, read them (DESKTOP_INPUTS).
 */
export const RUST_INPUTS: readonly string[] = [
  ".github/workflows/gate.yml",
  ".nvmrc",
  "apps/app/public/index.html",
  "apps/app/src/release.ts",
  "apps/desktop/src-tauri/**",
  "apps/edge/src/errors.ts",
  "apps/edge/src/log.ts",
  "apps/extension/build.mjs",
  ...HOME_BUNDLE,
  ...HOME_ON_A_MAC,
  "crypto/**",
  "docs/specs/*/*.vectors.json",
  "docs/specs/commands/sylo-tool.json",
  "docs/specs/device-host/v1.md",
  "docs/specs/home/v1.md",
  "package.json",
  "packages/diagnostics/src/error-event.ts",
  "packages/diagnostics/src/fields.ts",
  "packages/diagnostics/src/stack.ts",
  "packages/protocol/package.json",
  "packages/protocol/src/base64url.ts",
  "packages/protocol/src/box/sylo-config.ts",
  "packages/vectors/coverage.json",
  "packages/vectors/package.json",
  "packages/vectors/src/vectors.ts",
  "tools/ci/apple-root-ca.pem",
  "tools/ci/key-origins.sh",
  "tools/ci/rust.sh",
  "tools/ci/rust_checks.py",
  "tools/ci/toolchain.sh",
  "tools/ci/toolchain/**",
  "tools/ci/win-sign.sh",
  "tools/src/ci/**",
  "tools/src/deps-check.ts",
  "tools/src/home-component.ts",
];

/** The crypto core's crates the desktop app links as path dependencies, as the desktop's crate gates stamp them (rust_checks.py `linked`). */
const DESKTOP_LINKED_CRATES: readonly string[] = [
  "crypto/Cargo.toml",
  "crypto/core/Cargo.toml",
  "crypto/core/src/**",
  "crypto/native/Cargo.toml",
  "crypto/native/src/**",
  "crypto/rustfmt.toml",
  "crypto/wasm/Cargo.toml",
  "crypto/wasm/src/**",
];

/**
 * What the desktop app's web bundle is built from (desktop-release.yml's web job runs the app's `build:web` on the commit): the app, and the
 * workspace packages it and theirs run with at run time (their `dependencies`; growth and vectors are the app's dev dependencies, read by tests alone),
 * with the crypto package's TypeScript beside the module it ships (not the phones' binding, which the web build never runs). A change to one is what a desktop user sees, so a push to main that changes one
 * publishes a staging release (deploy.yml's desktop-release). The rust job checks none of it (a pull request that changes only these skips the desktop
 * jobs, whose rust job it follows; the app's own checks cover the web build there), which is why DESKTOP_INPUTS is a superset of RUST_INPUTS' share.
 */
export const WEB_BUNDLE_INPUTS: readonly string[] = [
  "apps/app/**",
  "crypto/wasm/package.json",
  "crypto/wasm/ts/**",
  "packages/bundle/**",
  "packages/call/**",
  "packages/connectors/**",
  "packages/diagnostics/**",
  "packages/mepedia/**",
  "packages/protocol/**",
];

/**
 * What CI's desktop jobs build from, as glob paths from the repository's root: the desktop app's Rust workspace, the scripts that gate and build
 * it, and the workflow and change script that run them, with Node, which runs the crates' allowlist; the crypto core's crates it links (their
 * manifests and sources, crypto/'s workspace manifest and rustfmt.toml: what the gates' stamp covers); and the files outside the workspace its
 * tests read (a repo check follows its `include_str!`s): the extension's build script, whose names the app's manifest must accept, four specs' vectors, the device-host and home specs' text, the app's release.ts and web document, the
 * Rust side's claims file, and the error scrubber and the edge's reporter, whose rules the keeper's scrub of a home's reports is held to; and what builds the home's
 * bundle a release carries (HOME_BUNDLE). Spec text other than that changes no desktop build. Each is one the rust job checks too, whose shipped module the jobs' web
 * build takes, but for WEB_BUNDLE_INPUTS: the app's web build is what the desktop app shows, so a change there publishes a release (a desktop
 * user would otherwise never get an interface fix until some Rust change happened to land after it).
 */
export const DESKTOP_INPUTS: readonly string[] = [
  ".github/workflows/gate.yml",
  ".nvmrc",
  "apps/app/public/index.html",
  "apps/app/src/release.ts",
  "apps/desktop/src-tauri/**",
  "apps/edge/src/errors.ts",
  "apps/edge/src/log.ts",
  "apps/extension/build.mjs",
  ...HOME_BUNDLE,
  ...HOME_ON_A_MAC,
  ...DESKTOP_LINKED_CRATES,
  "crypto/vectors/coverage.json",
  "docs/specs/base64url/v1.vectors.json",
  "docs/specs/client-protocol/v1.vectors.json",
  "docs/specs/commands/sylo-tool.json",
  "docs/specs/crypto-objects/v1.part2.vectors.json",
  "docs/specs/crypto-objects/v1.part3.vectors.json",
  "docs/specs/crypto-objects/v1.vectors.json",
  "docs/specs/device-host/v1.md",
  "docs/specs/device-host/v1.vectors.json",
  "docs/specs/home/v1.md",
  "docs/specs/key-release/v1.vectors.json",
  "packages/diagnostics/src/error-event.ts",
  "packages/diagnostics/src/fields.ts",
  "packages/diagnostics/src/stack.ts",
  "packages/protocol/src/box/sylo-config.ts",
  "tools/ci/apple-root-ca.pem",
  "tools/ci/key-origins.sh",
  "tools/ci/rust.sh",
  "tools/ci/rust_checks.py",
  "tools/ci/toolchain.sh",
  "tools/ci/toolchain/lock.json",
  "tools/src/ci/**",
  "tools/src/deps-check.ts",
  ...WEB_BUNDLE_INPUTS,
];

/**
 * What a pull request builds the desktop app on macOS and Windows for, beside Linux: what can build differently on another system, the app's
 * workspace, the crypto core it links, the script that builds it and the workflow, with the crates (SHARED_INPUTS). A change to the other DESKTOP_INPUTS, such as a vector
 * file its tests read or the change script, builds on Linux alone in a pull request, and on main while the desktop release, which builds all three, runs (deploy.yml); else main builds all three.
 */
export const DESKTOP_SYSTEM_INPUTS: readonly string[] = ["apps/desktop/src-tauri/**", ...HOME_ON_A_MAC, ...DESKTOP_LINKED_CRATES, "tools/ci/rust.sh"];

/** The systems desktop-release.yml builds the desktop app on, all of them, and those a pull request whose change can't build differently elsewhere builds on. */
export const DESKTOP_SYSTEMS = ["macos", "windows", "linux"] as const;
export const DESKTOP_PULL_REQUEST_SYSTEMS = ["linux"] as const;

/**
 * What CI's browser job builds and runs, as glob paths from the repository's root: the browser box's image, the broker in it and the sources it
 * shares, the code host's crates with the desktop workspace's manifest and lockfile and the crypto manifests it reads, the local runner that starts it, the workflow and change
 * script that run them, and Node, which runs the runner. The runner needs no installed package; the image installs the broker's own from the
 * lockfile, which `browserFingerprint` follows.
 */
export const BROWSER_INPUTS: readonly string[] = [
  ".github/workflows/gate.yml",
  ".github/workflows/ci-browser.yml",
  ".nvmrc",
  "apps/browser/**",
  "apps/desktop/src-tauri/Cargo.lock",
  "apps/desktop/src-tauri/Cargo.toml",
  "apps/desktop/src-tauri/code-host/**",
  "apps/desktop/src-tauri/host-core/**",
  "crypto/Cargo.toml",
  "crypto/core/Cargo.toml",
  "crypto/native/Cargo.toml",
  "crypto/wasm/Cargo.toml",
  "crypto/wasm/ts/**",
  "packages/protocol/src/**",
  "tools/src/ci/**",
];

/**
 * What CI's bench job builds and checks, as glob paths from the repository's root: the bench's container image, the runner and the terminal
 * client in it, the workspace packages they import with their manifests (their exports are how the runner finds them), the crypto core's
 * package, the patches and settings its install reads, and the workflow and change script that run it. The module itself is the rust job's;
 * the packages the image installs are followed through the lockfile by `benchFingerprint`.
 */
export const BENCH_IMAGE_INPUTS: readonly string[] = [
  ".github/workflows/gate.yml",
  "apps/bench/container/**",
  "tools/package.json",
  "tools/src/bench/**",
  "tools/chat/**",
  "packages/bench/**",
  "packages/protocol/package.json",
  "packages/protocol/src/**",
  "packages/mepedia/package.json",
  "packages/mepedia/src/**",
  "crypto/wasm/package.json",
  "crypto/wasm/ts/**",
  "patches/**",
  "pnpm-workspace.yaml",
  "tools/src/ci/**",
];

/**
 * The workspace projects whose runtime packages the bench's image installs. The runner's own project, `tools`, depends only on workspace
 * packages, which the image links and doesn't install, so a change to it shows in tools/package.json, an input of its own.
 */
export const BENCH_IMAGE_PROJECTS: readonly string[] = ["tools/chat", "packages/bench", "packages/protocol", "packages/mepedia"];

/** The workspace package whose tests the rust job runs, in Node and workerd: it runs with its devDependencies (Vitest, the Workers pool). */
export const MODULE_TEST_PACKAGES: readonly string[] = ["crypto/wasm"];

/**
 * The workspace package whose dev dependencies the desktop jobs run: the Tauri CLI, whose bundler makes the installers (rust.sh desktop
 * installers). A bump of it changes what they build, on every system, so the rust job, which they follow, runs too.
 */
export const DESKTOP_TOOL_PACKAGES: readonly string[] = ["apps/desktop"];

/** The Tauri CLI as one commit's lockfile and workspace pin it: its packages, with their platform binaries, and the catalog's lines about them. */
function desktopTools(read: (path: string) => string): string[] {
  const closure = lockfileClosure(read("pnpm-lock.yaml"), DESKTOP_TOOL_PACKAGES, "with-dev");
  return [...closure, ...workspaceLines(read("pnpm-workspace.yaml"), new Set(closure.map(packageName)))];
}

/** What the WebAssembly module is built from: crypto/'s tree (sources, Cargo.lock, the toolchain pin) and the scripts that build and check it. */
export const MODULE_INPUTS: readonly string[] = [
  "crypto",
  "tools/ci/rust.sh",
  "tools/ci/rust_checks.py",
  "tools/ci/toolchain.sh",
  "tools/ci/toolchain/lock.json",
];

const COMMIT = /^[0-9a-f]{40}$/;
// The cargo release age the gates hold crates to.
const RELEASE_AGE = /^minimumReleaseAge\s*:/;

/**
 * What the rust job runs with in one commit's shared inputs: the packages the module's tests resolve to, the workspace's lines about them and
 * its release age, and the allowlist beyond its npm packages (the crates the gates read); and the Tauri CLI, so the desktop jobs, which wait
 * for this one, run when it changes.
 */
function fingerprint(read: (path: string) => string): string {
  const closure = lockfileClosure(read("pnpm-lock.yaml"), MODULE_TEST_PACKAGES, "with-dev");
  const yaml = read("pnpm-workspace.yaml");
  const workspace = [...workspaceLines(yaml, new Set(closure.map(packageName))), ...yaml.split(/\r?\n/).filter((line) => RELEASE_AGE.test(line))];
  return [...closure, ...workspace, ...desktopTools(read), allowlistBeyondNpm(read("tools/deps.allowlist.json"))].join("\n");
}

/**
 * What the desktop jobs build with in one commit's shared inputs: the crates' allowlist (the allowlist beyond its npm packages) and release
 * age, and the Tauri CLI that makes the installers.
 */
function desktopFingerprint(read: (path: string) => string): string {
  const ages = read("pnpm-workspace.yaml")
    .split(/\r?\n/)
    .filter((line) => RELEASE_AGE.test(line));
  return [...ages, ...desktopTools(read), allowlistBeyondNpm(read("tools/deps.allowlist.json"))].join("\n");
}

/**
 * What the desktop jobs' web bundle installs in one commit's shared inputs: the app's runtime packages as the lockfile pins them (the build tool, the
 * framework and what the screens import), and the workspace's lines about them, so a bump of one publishes a release.
 */
function webBundleFingerprint(read: (path: string) => string): string {
  const closure = lockfileClosure(read("pnpm-lock.yaml"), ["apps/app"], "runtime");
  return [...closure, ...workspaceLines(read("pnpm-workspace.yaml"), new Set(closure.map(packageName)))].join("\n");
}

/**
 * Whether the commits after `before` up to `after` change what CI's rust job checks: RUST_INPUTS, or, through SHARED_INPUTS, a package the
 * module's tests run with, the crates' allowlist or their release age.
 */
export function rustChanged(before: string, after: string, git: Git = runGit): Decision {
  return inputsChanged(before, after, { inputs: RUST_INPUTS, fingerprint, what: "the rust job checks", runs: "it runs" }, git);
}

/**
 * Whether the commits after `before` up to `after` change what CI's desktop jobs build: DESKTOP_INPUTS, or, through SHARED_INPUTS, the crates'
 * allowlist or their release age, the Tauri CLI, or a package the web bundle runs with. The systems it builds on (desktopSystems) don't follow the
 * last: a web bundle builds the same on all three.
 */
export function desktopChanged(before: string, after: string, git: Git = runGit): Decision {
  const both = (read: (path: string) => string): string => `${desktopFingerprint(read)}\n${webBundleFingerprint(read)}`;
  return inputsChanged(before, after, { inputs: DESKTOP_INPUTS, fingerprint: both, what: "the desktop jobs build", runs: "they run" }, git);
}

/**
 * What a pull request into dev lints the desktop app for (tools/ci/rust.sh desktop lint, a step of gate.yml's checks job): the app's workspace, the
 * crypto core's crates it links, the script that lints it, the edge's log, whose line format the home supervisor's test pins (output.rs reads it with
 * `include_str!`), and the app's web document, whose canvas colours the window opens in (window.rs). Not the web bundle: Clippy compiles a stub in its place.
 */
export const DESKTOP_LINT_INPUTS: readonly string[] = [
  "apps/app/public/index.html",
  "apps/desktop/src-tauri/**",
  "apps/edge/src/log.ts",
  ...DESKTOP_LINKED_CRATES,
  "tools/ci/rust.sh",
];

/**
 * Whether the commits after `before` up to `after` change what the desktop lint checks: DESKTOP_LINT_INPUTS, or, through SHARED_INPUTS, the crates
 * the app is built from or their allowlist or release age.
 */
export function desktopLintChanged(before: string, after: string, git: Git = runGit): Decision {
  return inputsChanged(before, after, { inputs: DESKTOP_LINT_INPUTS, fingerprint: desktopFingerprint, what: "the desktop lint checks", runs: "it runs" }, git);
}

/**
 * Which systems the desktop jobs build on for the commits after `before` up to `after`: all of them when DESKTOP_SYSTEM_INPUTS or the crates
 * changed, or when there's nothing to compare with, else Linux alone.
 */
export function desktopSystems(before: string, after: string, git: Git = runGit): { readonly systems: readonly string[]; readonly why: string } {
  const decision = inputsChanged(
    before,
    after,
    { inputs: DESKTOP_SYSTEM_INPUTS, fingerprint: desktopFingerprint, what: "builds differently on macOS and Windows", runs: "all three systems build" },
    git,
  );
  return decision.run ? { systems: DESKTOP_SYSTEMS, why: decision.why } : { systems: DESKTOP_PULL_REQUEST_SYSTEMS, why: `${decision.why} Linux alone builds.` };
}

/** What the browser box's image installs in one commit's shared inputs: the broker's runtime packages, as the lockfile pins them. */
function browserFingerprint(read: (path: string) => string): string {
  return lockfileClosure(read("pnpm-lock.yaml"), ["apps/browser"], "runtime").join("\n");
}

/**
 * Whether the commits after `before` up to `after` change what CI's browser job builds and runs: BROWSER_INPUTS, or, through the lockfile, a
 * package the broker runs with.
 */
export function browserChanged(before: string, after: string, git: Git = runGit): Decision {
  return inputsChanged(before, after, { inputs: BROWSER_INPUTS, fingerprint: browserFingerprint, what: "the browser job builds", runs: "it runs" }, git);
}

/**
 * What the check of the browser box's pinned programs reads (tools/src/deps-check.ts, `box`): the Dockerfile that pins them and the check. It asks
 * GitHub's releases and the vendor's downloads, so a run whose change can't alter its answer leaves it out: an outage there is then no other change's red.
 */
export const BOX_PINS_INPUTS: readonly string[] = ["apps/browser/image/Dockerfile", "tools/src/deps-check.ts"];

/** Whether the commits after `before` up to `after` change what the box's pins are checked by: BOX_PINS_INPUTS, or the release age they are held to. */
export function boxPinsChanged(before: string, after: string, git: Git = runGit): Decision {
  const age = (read: (path: string) => string): string =>
    read("pnpm-workspace.yaml")
      .split(/\r?\n/)
      .filter((line) => RELEASE_AGE.test(line))
      .join("\n");
  return inputsChanged(before, after, { inputs: BOX_PINS_INPUTS, fingerprint: age, what: "the check of the box's pins reads", runs: "it runs" }, git);
}

/** What the bench's image installs in one commit's shared inputs: the runtime packages of the projects it installs, as the lockfile pins them. */
function benchFingerprint(read: (path: string) => string): string {
  return lockfileClosure(read("pnpm-lock.yaml"), BENCH_IMAGE_PROJECTS, "runtime").join("\n");
}

/**
 * Whether the commits after `before` up to `after` change what CI's bench job builds and checks: BENCH_IMAGE_INPUTS, or, through the lockfile, a
 * package the runner or the terminal client runs with.
 */
export function benchChanged(before: string, after: string, git: Git = runGit): Decision {
  return inputsChanged(before, after, { inputs: BENCH_IMAGE_INPUTS, fingerprint: benchFingerprint, what: "the bench job builds", runs: "it runs" }, git);
}

/**
 * What the server image's test build (selfhost-image.yml) builds and tries, as glob paths from the repository's root: the workflow, the files every
 * install reads, the workspace packages the backend, the image's own package and the terminal client are built from, the spec data those packages load,
 * what the image's Dockerfile copies by name, and the copy-out, which decides what the public copy the image is built from holds. The shared inputs are
 * inputs here, as the image installs from them whole. tools/src/ci/selfhost-image.test.ts holds the list to the tree.
 */
export const SELFHOST_IMAGE_INPUTS: readonly string[] = [
  ".github/workflows/selfhost-image.yml",
  ".nvmrc",
  "package.json",
  "patches/**",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "tsconfig.json",
  "apps/api/**",
  "apps/edge/**",
  "apps/home/**",
  "apps/selfhost/**",
  "crypto/**",
  "docs/specs/**",
  "packages/bundle/**",
  "packages/call/**",
  "packages/cli/**",
  "packages/connectors/**",
  "packages/diagnostics/**",
  "packages/domain/**",
  "packages/growth/**",
  "packages/loop/**",
  "packages/mepedia/**",
  "packages/protocol/**",
  "packages/slack/**",
  "packages/vectors/**",
  "tools/chat/**",
  "tools/ci/key-origins.sh",
  "tools/ci/rust.sh",
  "tools/ci/rust_checks.py",
  "tools/ci/toolchain.sh",
  "tools/ci/toolchain/lock.json",
  "tools/deps.allowlist.json",
  "tools/package.json",
  "tools/src/deps-check.ts",
  "tools/src/oss/**",
];

/** Whether the commits after `before` up to `after` change what the server image's test build builds and tries: SELFHOST_IMAGE_INPUTS. */
export function selfhostImageChanged(before: string, after: string, git: Git = runGit): Decision {
  const lockfile = (read: (path: string) => string): string => read("pnpm-lock.yaml");
  return inputsChanged(before, after, { inputs: SELFHOST_IMAGE_INPUTS, fingerprint: lockfile, what: "the image's test build builds", runs: "it runs" }, git);
}

/**
 * The cache key of the WebAssembly module built from `commit`: a hash of the git ids of MODULE_INPUTS there, so two commits share a module
 * exactly when crypto/ and its build scripts are the same.
 */
export function moduleKey(commit: string, git: Git = runGit): string {
  if (!COMMIT.test(commit)) {
    throw new Error(`${commit} isn't a full commit id`);
  }
  const ids = git(["rev-parse", ...MODULE_INPUTS.map((path) => `${commit}:${path}`)])
    .split(/\r?\n/)
    .filter((line) => line !== "");
  if (ids.length !== MODULE_INPUTS.length) {
    throw new Error(`git named ${ids.length} objects for the ${MODULE_INPUTS.length} module inputs`);
  }
  const named = MODULE_INPUTS.map((path, at) => `${path} ${ids[at]}`).join("\n");
  return `sylo-crypto-wasm-${createHash("sha256").update(named).digest("hex")}`;
}
