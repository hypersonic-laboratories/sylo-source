import { setDefaultResultOrder } from "node:dns";
import { existsSync, globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const ALLOWLIST_PATH = "tools/deps.allowlist.json";
// Python requirement files, each read by a tool that runs outside the product (never shipped), installed with pip's --require-hashes.
export const PYTHON_REQUIREMENTS: readonly string[] = ["crypto/vectorgen/requirements.txt"];
// A Cargo workspace the crate gates read: its folder, the allowlist section naming its crates, and the section of its release-age exclusions.
// Every crate in its lockfile, direct or not, must be on that section and past the release age, or be one of its own exclusions. Each
// workspace has sections of its own, so a crate or an early version let in for one isn't in the other, and each exclusion is checked against
// its own workspace's lockfile alone (a check that reads one workspace, as rust.sh's copies of crypto/ do, sees only that one's).
// `linked` names the path crates of another workspace here that it builds, each by its package name and folder from the repository's root:
// that workspace's own gates check them, and here each passes only from exactly that folder.
export interface CargoWorkspace {
  readonly dir: string;
  readonly section: string;
  readonly ageExclude: string;
  readonly linked?: Readonly<Record<string, string>>;
}
export const CRYPTO_WORKSPACE: CargoWorkspace = { dir: "crypto", section: "cargo", ageExclude: "cargoReleaseAgeExclude" };
// The desktop app links the crypto core's native instance, and through it the dispatcher and the core, as the phones' binding does.
export const DESKTOP_WORKSPACE: CargoWorkspace = {
  dir: "apps/desktop/src-tauri",
  section: "cargoDesktop",
  ageExclude: "cargoDesktopReleaseAgeExclude",
  linked: { "sylo-crypto-core": "crypto/core", "sylo-crypto-native": "crypto/native", "sylo-crypto-wasm": "crypto/wasm" },
};
export const CARGO_WORKSPACES: readonly CargoWorkspace[] = [CRYPTO_WORKSPACE, DESKTOP_WORKSPACE];
export const lockPath = (workspace: CargoWorkspace): string => `${workspace.dir}/Cargo.lock`;
const manifestPath = (workspace: CargoWorkspace): string => `${workspace.dir}/Cargo.toml`;
export const CARGO_LOCK = lockPath(CRYPTO_WORKSPACE);
// Exact crate@version entries let in before the release age, each with why; removed once the version is old enough. crypto/'s section; each
// workspace names its own (CargoWorkspace.ageExclude).
export const CARGO_AGE_EXCLUDE = CRYPTO_WORKSPACE.ageExclude;
// The programs the browser box's image downloads by version and SHA-256, which no lockfile holds. Its build checks each file's hash; here each
// version must be past the release age, and so must each file, as a release's files can be replaced under a version that was published long ago.
export const BOX_IMAGE = "apps/browser/image/Dockerfile";
export interface BoxProgram {
  /** The Dockerfile's argument that pins the version. */
  readonly versionArg: string;
  /** The npm package its vendor publishes each version under, at the same time: npm's registry says when, with no token or rate limit. */
  readonly npm: string;
  /** Every file the image downloads for that version, on each architecture. */
  readonly files: (version: string) => readonly string[];
}
export const BOX_PROGRAMS: readonly BoxProgram[] = [
  {
    versionArg: "CLAUDE_CODE_VERSION",
    npm: "@anthropic-ai/claude-code",
    files: (version) => ["linux-x64", "linux-arm64"].map((arch) => `https://downloads.claude.ai/claude-code-releases/${version}/${arch}/claude`),
  },
  {
    versionArg: "CODEX_VERSION",
    npm: "@openai/codex",
    files: (version) =>
      ["codex", "bwrap"].flatMap((program) =>
        ["x86_64", "aarch64"].map((arch) => `https://github.com/openai/codex/releases/download/rust-v${version}/${program}-${arch}-unknown-linux-musl.tar.gz`),
      ),
  },
];
const NPM_REGISTRY = "https://registry.npmjs.org/";
const CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index";
const SPARSE_INDEX = "https://index.crates.io/";

// SDKs whose job is sending usage or monitoring data to a third party, refused even as a transitive dependency.
// Errors go only to our own GlitchTip, through the Sentry SDKs on the allowlist. An entry ending in "/" is a whole scope.
export const DENIED: readonly string[] = [
  "@amplitude/",
  "@bugsnag/",
  "@datadog/",
  "@newrelic/",
  "@react-native-firebase/analytics",
  "@segment/",
  "@vercel/analytics",
  "amplitude-js",
  "dd-trace",
  "expo-insights",
  "logrocket",
  "mixpanel",
  "mixpanel-browser",
  "newrelic",
  "posthog-js",
  "posthog-node",
  "posthog-react-native",
  "react-ga4",
];

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;
const LOCKFILE_VERSION = "lockfileVersion: '9.0'";
const WORKSPACE_ITEM = /^\s+-\s+(["']?)([^"'#\s]+)\1\s*(?:#.*)?$/;
const BLANK_OR_COMMENT = /^\s*(?:#.*)?$/;
const LOCKFILE_KEY = /^ {2}(['"]?)([^\s'"].*)\1:$/;
const CARGO_LOCK_VERSION = "version = 4";
const CARGO_LOCK_HEADER: readonly string[] = [
  "# This file is automatically @generated by Cargo.",
  "# It is not intended for manual editing.",
  CARGO_LOCK_VERSION,
];
// A value cargo writes holds no quote or backslash, so an escape sequence never reaches the checks.
const CARGO_LOCK_FIELD = /^(name|version|source|checksum) = "([^"\\]*)"$/;
// " name", " name version" or " name version (source)", each followed by a comma.
const CARGO_LOCK_DEPENDENCY = /^ "[A-Za-z0-9_-]+(?: [0-9A-Za-z.+-]+)?(?: \([^()"\\]+\))?",$/;
const WORKSPACE_MEMBERS = /^members = \[(?:"[a-z0-9_-]+"(?:, "[a-z0-9_-]+")*)?\]$/;
const PACKAGE_NAME = /^name = "([a-z0-9_-]+)"$/;
const CRATE_AT_VERSION = /^[A-Za-z0-9_-]+@\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const RELEASE_AGE = /^minimumReleaseAge:\s*(\d+)\s*(?:#.*)?$/;
const MS_PER_MINUTE = 60_000;
// Waits before the later tries of a request; a request is tried once more than there are waits.
const INDEX_RETRY_DELAYS_MS: readonly number[] = [1_000, 4_000, 10_000];
// The same for the box's programs: GitHub's downloads answer 504 for minutes at a time, so these wait about 4 minutes in all.
const BOX_RETRY_DELAYS_MS: readonly number[] = [1_000, 4_000, 15_000, 30_000, 60_000, 120_000];
const INDEX_TIMEOUT_MS = 30_000;
// Requests in flight at once: some 650 crates fetched all at once can exhaust a runner's sockets or trip the CDN, and then every fetch fails.
const INDEX_CONCURRENCY = 16;
const HTTP_SERVER_ERROR = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isDenied(name: string): boolean {
  return DENIED.some((entry) => (entry.endsWith("/") ? name.startsWith(entry) : name === entry));
}

export function parseAllowlist(json: string): ReadonlySet<string> {
  const value: unknown = JSON.parse(json);
  if (!isRecord(value) || !isRecord(value.packages) || !Object.values(value.packages).every((why) => typeof why === "string" && why !== "")) {
    throw new Error(`${ALLOWLIST_PATH} must map each package name under "packages" to why we use it`);
  }
  return new Set(Object.keys(value.packages));
}

// The names in one of the allowlist's optional sections, each mapped to a reason; an absent section allows nothing.
function sectionKeys(json: string, section: string, what: string): string[] {
  const value: unknown = JSON.parse(json);
  const entries = isRecord(value) ? (value[section] ?? {}) : undefined;
  if (!isRecord(entries) || !Object.values(entries).every((why) => typeof why === "string" && why !== "")) {
    throw new Error(`${ALLOWLIST_PATH} must map each ${what} under "${section}" to why`);
  }
  return Object.keys(entries);
}

// The allowlist's "python" section, by normalized name (PEP 503).
export function parsePythonAllowlist(json: string): ReadonlySet<string> {
  return new Set(sectionKeys(json, "python", "Python package").map(normalizePythonName));
}

// A workspace's section of the allowlist ("cargo" for crypto/): crate names as Cargo.lock spells them.
export function parseCargoAllowlist(json: string, section = CRYPTO_WORKSPACE.section): ReadonlySet<string> {
  return new Set(sectionKeys(json, section, "crate"));
}

// A workspace's release-age exclusions ("cargoReleaseAgeExclude" for crypto/), by exact crate@version.
export function parseCargoAgeExclude(json: string, section = CARGO_AGE_EXCLUDE): ReadonlySet<string> {
  const keys = sectionKeys(json, section, "crate@version");
  const inexact = keys.filter((key) => !CRATE_AT_VERSION.test(key));
  if (inexact.length > 0) {
    throw new Error(`${ALLOWLIST_PATH}: "${section}" takes exact crate@version entries only, not ${inexact.join(", ")}`);
  }
  return new Set(keys);
}

export function normalizePythonName(name: string): string {
  return name.replace(/[-_.]+/g, "-").toLowerCase();
}

const PYTHON_PIN = /^[A-Za-z0-9][A-Za-z0-9._-]*==[0-9][0-9A-Za-z.!+-]*$/;
const PYTHON_HASH = /^--hash=sha256:[0-9a-f]{64}$/;

// Each requirement must be an exact pin with at least one sha256 hash, so pip installs only the files reviewed; nothing else may appear.
export function requirementsProblems(path: string, text: string, allowed: ReadonlySet<string>): string[] {
  const found: string[] = [];
  const logical = text
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .map((line) => line.replace(/(?:^|\s)#.*$/, "").trim())
    .filter((line) => line !== "");
  for (const line of logical) {
    const [requirement = "", ...options] = line.split(/\s+/);
    if (!PYTHON_PIN.test(requirement)) {
      found.push(`${path}: ${requirement} is not an exact name==version pin`);
      continue;
    }
    const name = requirement.slice(0, requirement.indexOf("=="));
    if (!allowed.has(normalizePythonName(name))) {
      found.push(`${path}: ${name} is not on ${ALLOWLIST_PATH} under "python"`);
    }
    if (options.length === 0 || !options.every((option) => PYTHON_HASH.test(option))) {
      found.push(`${path}: ${name} needs its sha256 hashes and nothing else`);
    }
  }
  return found;
}

// The `packages:` list of pnpm-workspace.yaml, in the block style that file uses.
export function workspacePatterns(yaml: string): string[] {
  const lines = yaml.split(/\r?\n/);
  const start = lines.findIndex((line) => /^packages:\s*(?:#.*)?$/.test(line));
  if (start === -1) {
    throw new Error("pnpm-workspace.yaml has no block-style packages: list");
  }
  const patterns: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (WORKSPACE_ITEM.test(line)) {
      patterns.push(line.replace(WORKSPACE_ITEM, "$2"));
    } else if (!BLANK_OR_COMMENT.test(line)) {
      break;
    }
  }
  return patterns;
}

export function workspaceManifests(repoRoot: string): string[] {
  const patterns = workspacePatterns(readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8"));
  const include = patterns.filter((pattern) => !pattern.startsWith("!"));
  const excluded = patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1));
  const exclude = new Set(globSync(excluded, { cwd: repoRoot }));
  const dirs = globSync(include, { cwd: repoRoot }).filter((dir) => !exclude.has(dir));
  const manifests = dirs.map((dir) => `${dir.replaceAll("\\", "/")}/package.json`).filter((path) => existsSync(join(repoRoot, path)));
  return ["package.json", ...manifests.sort()];
}

function dependencyProblem(name: string, spec: unknown, allowed: ReadonlySet<string>): string | undefined {
  // Our own packages come only from the workspace, so a typo or a broken link can't fall through to the registry.
  if (name.startsWith("@sylo/")) {
    return typeof spec === "string" && spec.startsWith("workspace:") ? undefined : "must use a workspace: version";
  }
  return allowed.has(name) ? undefined : `is not on ${ALLOWLIST_PATH}`;
}

export function manifestProblems(path: string, manifest: unknown, allowed: ReadonlySet<string>): string[] {
  if (!isRecord(manifest)) {
    return [`${path}: not a JSON object`];
  }
  const found: string[] = [];
  for (const field of DEPENDENCY_FIELDS) {
    const deps = manifest[field] ?? {};
    if (!isRecord(deps)) {
      found.push(`${path}: ${field} is not an object`);
      continue;
    }
    for (const [name, spec] of Object.entries(deps)) {
      const problem = dependencyProblem(name, spec, allowed);
      if (problem !== undefined) {
        found.push(`${path}: ${name} (${field}) ${problem}`);
      }
    }
  }
  return found;
}

// Package names from the `packages:` section of a version 9 pnpm-lock.yaml, whose keys are `name@version:` at two spaces.
export function lockfilePackageNames(lock: string): string[] {
  const lines = lock.split(/\r?\n/);
  if (lines[0] !== LOCKFILE_VERSION) {
    throw new Error(`pnpm-lock.yaml: expected ${LOCKFILE_VERSION}; update this check for the new format`);
  }
  const start = lines.indexOf("packages:");
  const names = new Set<string>();
  for (const line of start === -1 ? [] : lines.slice(start + 1)) {
    if (/^\S/.test(line)) {
      break;
    }
    if (LOCKFILE_KEY.test(line)) {
      const key = line.replace(LOCKFILE_KEY, "$2");
      const versionAt = key.indexOf("@", 1);
      names.add(versionAt === -1 ? key : key.slice(0, versionAt));
    }
  }
  return [...names].sort();
}

export function lockfileProblems(names: readonly string[]): string[] {
  const found: string[] = [];
  for (const name of names) {
    if (isDenied(name)) {
      found.push(`pnpm-lock.yaml: ${name} sends usage or monitoring data to a third party`);
    }
    if (name.startsWith("@sylo/")) {
      found.push(`pnpm-lock.yaml: ${name} resolves from a registry, not the workspace`);
    }
  }
  return found;
}

export interface LockedCrate {
  readonly name: string;
  readonly version: string;
  // Absent for our own crates, which come from the workspace.
  readonly source: string | undefined;
  readonly checksum: string | undefined;
}

interface LockReader {
  readonly tables: Map<string, string>[];
  inDependencies: boolean;
}

function lockKey(line: string): string | undefined {
  if (line === "dependencies = [") {
    return "dependencies";
  }
  return CARGO_LOCK_FIELD.test(line) ? line.replace(CARGO_LOCK_FIELD, "$1") : undefined;
}

// One line after the header, against the forms cargo writes; returns what's wrong with it, if anything.
function readLockLine(reader: LockReader, line: string): string | undefined {
  if (reader.inDependencies) {
    reader.inDependencies = line !== "]";
    return line === "]" || CARGO_LOCK_DEPENDENCY.test(line) ? undefined : "isn't a dependency as cargo writes one";
  }
  if (line === "") {
    return undefined;
  }
  if (line === "[[package]]") {
    reader.tables.push(new Map());
    return undefined;
  }
  const table = reader.tables.at(-1);
  const key = lockKey(line);
  if (table === undefined || key === undefined) {
    return "isn't a line cargo writes in a version 4 Cargo.lock";
  }
  if (table.has(key)) {
    return `repeats ${key}`;
  }
  reader.inDependencies = key === "dependencies";
  table.set(key, reader.inDependencies ? "" : line.replace(CARGO_LOCK_FIELD, "$2"));
  return undefined;
}

// The crates in a version 4 Cargo.lock, read only in the exact form cargo writes it. Any other line throws, valid TOML or not
// ([[ package ]], a comment after a header, an escaped value): cargo reads such a file as unchanged, and a skipped table would hide its crate.
export function cargoLockCrates(lock: string, path = CARGO_LOCK): LockedCrate[] {
  const lines = lock.split(/\r?\n/);
  if (CARGO_LOCK_HEADER.some((header, index) => lines[index] !== header)) {
    throw new Error(`${path}: expected cargo's header and ${CARGO_LOCK_VERSION}; update this check for the new format`);
  }
  const reader: LockReader = { tables: [], inDependencies: false };
  lines.forEach((line, index) => {
    const problem = index < CARGO_LOCK_HEADER.length ? undefined : readLockLine(reader, line);
    if (problem !== undefined) {
      throw new Error(`${path}:${index + 1}: ${JSON.stringify(line)} ${problem}; this check reads Cargo.lock only as cargo writes it`);
    }
  });
  if (reader.inDependencies) {
    throw new Error(`${path}: a dependencies list doesn't end`);
  }
  return reader.tables.map((fields) => {
    const name = fields.get("name");
    const version = fields.get("version");
    if (name === undefined || version === undefined) {
      throw new Error(`${path}: a [[package]] has no name or version`);
    }
    return { name, version, source: fields.get("source"), checksum: fields.get("checksum") };
  });
}

// The package names of the workspace's members: the [package] beside its [workspace], which Cargo takes as a member whatever else the
// manifest lists, and its Cargo.toml's one-line `members` list of folders with the `name` in each folder's [package]. Any other form
// throws, so this check changes with them.
export function workspaceMemberNames(repoRoot: string, workspace = CRYPTO_WORKSPACE): ReadonlySet<string> {
  const manifest = manifestPath(workspace);
  const lines = readFileSync(join(repoRoot, manifest), "utf8").split(/\r?\n/);
  const listed = lines.filter((line) => line.startsWith("members"));
  const root = lines.includes("[workspace]") && lines.includes("[package]") ? [memberName(repoRoot, manifest)] : [];
  if (listed.length === 0 && root.length > 0) {
    return new Set(root);
  }
  const [members = ""] = listed;
  if (listed.length !== 1 || !WORKSPACE_MEMBERS.test(members)) {
    throw new Error(`${manifest}: expected one line members = ["folder", ...]; update this check for the new form`);
  }
  const folders = [...members.matchAll(/"([^"]+)"/g)].map(([, dir = ""]) => memberName(repoRoot, `${workspace.dir}/${dir}/Cargo.toml`));
  return new Set([...root, ...folders]);
}

// The names of the path crates `workspace` links from another workspace, each checked against its folder's manifest, so an entry can't name
// one crate and let in another.
export function linkedNames(repoRoot: string, workspace: CargoWorkspace): ReadonlySet<string> {
  return new Set(
    Object.entries(workspace.linked ?? {}).map(([name, dir]) => {
      const found = memberName(repoRoot, `${dir}/Cargo.toml`);
      if (found !== name) {
        throw new Error(`${dir}/Cargo.toml: names ${found}, but ${manifestPath(workspace)}'s gates link it as ${name}; update CargoWorkspace.linked`);
      }
      return name;
    }),
  );
}

// Where each path crate `workspace` links must come from: its manifest's absolute path, as `cargo metadata` gives it.
export function linkedManifests(repoRoot: string, workspace: CargoWorkspace): ReadonlyMap<string, string> {
  return new Map(Object.entries(workspace.linked ?? {}).map(([name, dir]) => [name, resolve(repoRoot, dir, "Cargo.toml")]));
}

function memberName(repoRoot: string, path: string): string {
  const lines = readFileSync(join(repoRoot, path), "utf8").split(/\r?\n/);
  const start = lines.indexOf("[package]");
  const end = lines.findIndex((text, index) => index > start && text.startsWith("["));
  const nameLine = lines.slice(start + 1, end === -1 ? undefined : end).find((text) => PACKAGE_NAME.test(text));
  if (start === -1 || nameLine === undefined) {
    throw new Error(`${path}: expected name = "..." under [package]`);
  }
  return nameLine.replace(PACKAGE_NAME, "$1");
}

function lockedCrateProblem(crate: LockedCrate, allowed: ReadonlySet<string>, members: ReadonlySet<string>, workspace: CargoWorkspace): string | undefined {
  // Our own crates come only from the workspace (or the ones it links), so a typo or a broken path can't fall through to the registry, and a
  // path crate elsewhere in the repository can't pass for one of ours. `members` holds the linked crates' names too; cargo metadata's check
  // pins each to its folder.
  if (crate.source === undefined) {
    return members.has(crate.name) ? undefined : `is a path crate, not one of the workspace's members in ${manifestPath(workspace)} or a crate it links`;
  }
  if (crate.name.startsWith("sylo-") || members.has(crate.name)) {
    return "resolves from a registry, not the workspace";
  }
  if (crate.source !== CRATES_IO) {
    return `comes from ${crate.source}, not crates.io`;
  }
  return allowed.has(crate.name) ? undefined : `is not on ${ALLOWLIST_PATH} under "${workspace.section}"`;
}

export function cargoLockProblems(
  crates: readonly LockedCrate[],
  allowed: ReadonlySet<string>,
  members: ReadonlySet<string>,
  workspace = CRYPTO_WORKSPACE,
): string[] {
  // Each member is one path crate; a second under its name (another version, from another folder) would pass for it by name.
  const pathNames = crates.filter((crate) => crate.source === undefined).map((crate) => crate.name);
  const repeated = new Set(pathNames.filter((name, index) => pathNames.indexOf(name) !== index));
  return crates.flatMap((crate) => {
    const twin = crate.source === undefined && repeated.has(crate.name) ? "is one of two path crates under one name, so one isn't the member" : undefined;
    const problem = twin ?? lockedCrateProblem(crate, allowed, members, workspace);
    return problem === undefined ? [] : [`${lockPath(workspace)}: ${crate.name} ${crate.version} ${problem}`];
  });
}

const crateKey = (name: string, version: string, source: string | undefined): string => `${name} ${version} ${source ?? "(path)"}`;

interface MetadataPackage {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly source: string | null;
  readonly manifest: string;
}

function metadataPackage(value: unknown): MetadataPackage {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.version !== "string" ||
    !(value.source === null || typeof value.source === "string") ||
    typeof value.manifest_path !== "string"
  ) {
    throw new Error("cargo metadata: a package without a string id, name, version and manifest_path, and a source or null");
  }
  return { id: value.id, name: value.name, version: value.version, source: value.source, manifest: value.manifest_path };
}

// One spelling of a path for comparing two: absolute, and on Windows without case, as its file system has none.
function samePath(a: string, b: string): boolean {
  const spelled = (path: string): string => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path));
  return spelled(a) === spelled(b);
}

// Cargo's own reading of the lockfile (`cargo metadata --locked --offline --all-features --format-version 1`), checked after the fetch and
// before anything compiles: every crate it resolves must be one this reader found, and every path crate a workspace member or one the
// workspace links (`linked`: name to manifest path), built from exactly that crate's folder.
export function metadataProblems(
  metadata: unknown,
  crates: readonly LockedCrate[],
  path = CARGO_LOCK,
  linked: ReadonlyMap<string, string> = new Map(),
): string[] {
  if (!isRecord(metadata) || metadata.version !== 1 || !Array.isArray(metadata.packages) || !Array.isArray(metadata.workspace_members)) {
    throw new Error("cargo metadata: expected format version 1, with packages and workspace_members");
  }
  const read = new Set(crates.map((crate) => crateKey(crate.name, crate.version, crate.source)));
  const members = new Set(metadata.workspace_members);
  return metadata.packages.map(metadataPackage).flatMap((pkg) => {
    const found: string[] = [];
    if (!read.has(crateKey(pkg.name, pkg.version, pkg.source ?? undefined))) {
      found.push(`cargo resolves ${pkg.name} ${pkg.version} (${pkg.source ?? "a path crate"}), which ${path} doesn't hold as read here`);
    }
    const manifest = linked.get(pkg.name);
    if (pkg.source === null && !members.has(pkg.id) && (manifest === undefined || !samePath(pkg.manifest, manifest))) {
      found.push(`cargo builds ${pkg.name} ${pkg.version} from a path outside the workspace${manifest === undefined ? "" : `, not from ${manifest}`}`);
    }
    return found;
  });
}

// An exclusion naming a version its workspace's lockfile doesn't hold is stale, even when another workspace locks it. One whose version has
// aged is left for review, so main never fails on a date.
export function cargoAgeExcludeProblems(
  exclude: ReadonlySet<string>,
  crates: readonly LockedCrate[],
  where = CARGO_LOCK,
  section = CARGO_AGE_EXCLUDE,
): string[] {
  const locked = new Set(crates.map((crate) => `${crate.name}@${crate.version}`));
  return [...exclude].filter((entry) => !locked.has(entry)).map((entry) => `${ALLOWLIST_PATH}: ${entry} is under "${section}" but not in ${where}`);
}

// pnpm's release age for npm packages, in minutes, which this check applies to crates too, so every ecosystem has the same one.
export function minimumReleaseAge(yaml: string): number {
  const line = yaml.split(/\r?\n/).find((text) => RELEASE_AGE.test(text));
  if (line === undefined) {
    throw new Error("pnpm-workspace.yaml sets no minimumReleaseAge");
  }
  return Number.parseInt(line.replace(RELEASE_AGE, "$1"), 10);
}

// A crate's file in crates.io's sparse index, laid out as cargo reads it: by the lower-cased name's length, then its first letters.
export function sparseIndexPath(name: string): string {
  const lower = name.toLowerCase();
  if (lower.length <= 2) {
    return `${lower.length}/${lower}`;
  }
  if (lower.length === 3) {
    return `3/${lower.slice(0, 1)}/${lower}`;
  }
  return `${lower.slice(0, 2)}/${lower.slice(2, 4)}/${lower}`;
}

export type FetchIndexFile = (name: string) => Promise<string>;

export interface ReleaseAgeOptions {
  /** The lockfile the crates are from, for the problems' names; crypto/'s by default. */
  readonly lockPath?: string;
  readonly now: Date;
  readonly minimumMinutes: number;
  readonly exclude: ReadonlySet<string>;
  /** The allowlist section `exclude` is read from, for the problems' names; crypto/'s by default. */
  readonly excludeSection?: string;
  readonly fetchIndexFile: FetchIndexFile;
}

// A sparse index file holds one JSON object per published version, with its archive's checksum and, from crates.io, its publish time.
function indexVersions(file: string): Map<string, Record<string, unknown>> {
  const versions = new Map<string, Record<string, unknown>>();
  for (const line of file.split("\n").filter((text) => text.trim() !== "")) {
    const entry: unknown = JSON.parse(line);
    if (isRecord(entry) && typeof entry.vers === "string") {
      versions.set(entry.vers, entry);
    }
  }
  return versions;
}

async function readIndex(name: string, fetchIndexFile: FetchIndexFile): Promise<Map<string, Record<string, unknown>> | Error> {
  try {
    return indexVersions(await fetchIndexFile(name));
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

function ageProblem(crate: LockedCrate, index: Map<string, Record<string, unknown>> | Error | undefined, options: ReleaseAgeOptions): string | undefined {
  if (!(index instanceof Map)) {
    return `has an unchecked release age: crates.io's index couldn't be read (${index?.message ?? "not fetched"})`;
  }
  const entry = index.get(crate.version);
  if (entry === undefined) {
    return "is not in crates.io's index";
  }
  // Binds the publish time read to the archive cargo installs.
  if (entry.cksum !== crate.checksum) {
    return "has a checksum in Cargo.lock that crates.io didn't publish";
  }
  // A release-age exclusion never lets a yanked version in.
  if (entry.yanked !== false) {
    return entry.yanked === true ? "is yanked on crates.io" : "has no yanked flag in crates.io's index";
  }
  if (options.exclude.has(`${crate.name}@${crate.version}`)) {
    return undefined;
  }
  const published = typeof entry.pubtime === "string" ? Date.parse(entry.pubtime) : Number.NaN;
  if (Number.isNaN(published)) {
    return "has no publish time in crates.io's index";
  }
  const allowedFrom = published + options.minimumMinutes * MS_PER_MINUTE;
  if (allowedFrom <= options.now.getTime()) {
    return undefined;
  }
  const from = new Date(allowedFrom).toISOString();
  return `is younger than the release age of ${options.minimumMinutes} minutes: it can go in from ${from}, sooner only through "${options.excludeSection ?? CARGO_AGE_EXCLUDE}"`;
}

// Fails closed: a crate whose publish time can't be read, offline or otherwise, is a problem, never a pass.
export async function releaseAgeProblems(crates: readonly LockedCrate[], options: ReleaseAgeOptions): Promise<string[]> {
  const fromCratesIo = crates.filter((crate) => crate.source === CRATES_IO);
  const names = [...new Set(fromCratesIo.map((crate) => crate.name))];
  const entries: (readonly [string, Map<string, Record<string, unknown>> | Error])[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < names.length) {
      const name = names[next++] as string;
      entries.push([name, await readIndex(name, options.fetchIndexFile)] as const);
    }
  };
  await Promise.all(Array.from({ length: Math.min(INDEX_CONCURRENCY, names.length) }, worker));
  const indexes = new Map(entries);
  return fromCratesIo.flatMap((crate) => {
    const problem = ageProblem(crate, indexes.get(crate.name), options);
    return problem === undefined ? [] : [`${options.lockPath ?? CARGO_LOCK}: ${crate.name} ${crate.version} ${problem}`];
  });
}

export type Fetch = (url: URL, init: { signal: AbortSignal; method?: "HEAD" }) => Promise<Response>;
export type Sleep = (ms: number) => Promise<unknown>;

// One try: what `read` takes from the answer, or why it failed and whether another try could help (a network error or a 5xx; never a 404 or
// another answer).
async function tryRequest<T>(
  request: () => Promise<Response>,
  read: (response: Response) => T | Promise<T>,
): Promise<{ readonly value: T } | { readonly error: Error; readonly retry: boolean }> {
  try {
    const response = await request();
    if (response.ok) {
      return { value: await read(response) };
    }
    return { error: new Error(`HTTP ${response.status}`), retry: response.status >= HTTP_SERVER_ERROR };
  } catch (error) {
    // Node's fetch hides the reason (DNS, reset, timeout) in `cause`; keep it so a failed run names it.
    const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
    return { error: new Error(`${error instanceof Error ? error.message : String(error)}${cause}`), retry: true };
  }
}

async function withRetries<T>(
  request: () => Promise<Response>,
  read: (response: Response) => T | Promise<T>,
  retries: { readonly waits: readonly number[]; readonly sleep: Sleep },
): Promise<T> {
  let result = await tryRequest(request, read);
  for (const wait of retries.waits) {
    if ("value" in result || !result.retry) {
      break;
    }
    await retries.sleep(wait);
    result = await tryRequest(request, read);
  }
  if ("value" in result) {
    return result.value;
  }
  throw result.error;
}

// crates.io's sparse index: a static file per crate behind a CDN, the one cargo itself reads, needing no API token or rate limit.
export function cratesIoIndex(fetchFile: Fetch = fetch, sleep: Sleep = delay): FetchIndexFile {
  return (name) => {
    const url = new URL(sparseIndexPath(name), SPARSE_INDEX);
    return withRetries(
      () => fetchFile(url, { signal: AbortSignal.timeout(INDEX_TIMEOUT_MS) }),
      (response) => response.text(),
      { waits: INDEX_RETRY_DELAYS_MS, sleep },
    );
  };
}

/** When a box program's version was published and when each of its files last changed; each rejects when that can't be read. */
export interface BoxProgramTimes {
  readonly published: (npm: string, version: string) => Promise<string | undefined>;
  readonly changed: (file: string) => Promise<string | undefined>;
}

export function vendorTimes(fetchFile: Fetch = fetch, sleep: Sleep = delay): BoxProgramTimes {
  const retries = { waits: BOX_RETRY_DELAYS_MS, sleep };
  return {
    published: async (npm, version) => {
      const metadata = await withRetries(
        () => fetchFile(new URL(npm, NPM_REGISTRY), { signal: AbortSignal.timeout(INDEX_TIMEOUT_MS) }),
        (response): Promise<unknown> => response.json(),
        retries,
      );
      const time = isRecord(metadata) && isRecord(metadata.time) ? metadata.time[version] : undefined;
      return typeof time === "string" ? time : undefined;
    },
    // The headers alone, after the redirect GitHub answers with: the files are up to 300 MB.
    changed: (file) =>
      withRetries(
        () => fetchFile(new URL(file), { method: "HEAD", signal: AbortSignal.timeout(INDEX_TIMEOUT_MS) }),
        (response) => response.headers.get("last-modified") ?? undefined,
        retries,
      ),
  };
}

function pinnedVersion(dockerfile: string, arg: string): string {
  const pins = dockerfile.split(/\r?\n/).filter((line) => line.startsWith(`ARG ${arg}`));
  const version = pins[0]?.slice(`ARG ${arg}=`.length) ?? "";
  if (pins.length !== 1 || !EXACT_VERSION.test(version)) {
    throw new Error(`${BOX_IMAGE}: expected one line ARG ${arg}=<exact version>; update this check for the new form`);
  }
  return version;
}

async function timeProblem(
  read: Promise<string | undefined>,
  words: { readonly event: string; readonly source: string },
  age: { readonly now: Date; readonly minimumMinutes: number },
): Promise<string | undefined> {
  let time: string | undefined;
  try {
    time = await read;
  } catch (error) {
    return `has an unchecked release age: ${words.source} couldn't be read (${error instanceof Error ? error.message : String(error)})`;
  }
  const at = Date.parse(time ?? "");
  if (Number.isNaN(at)) {
    return `has an unchecked release age: ${words.source} doesn't say when it was ${words.event}`;
  }
  const allowedFrom = at + age.minimumMinutes * MS_PER_MINUTE;
  return allowedFrom <= age.now.getTime()
    ? undefined
    : `was ${words.event} within the release age of ${age.minimumMinutes} minutes: it can go in from ${new Date(allowedFrom).toISOString()}`;
}

// The box image's pinned programs, held to the release age the npm packages and crates have. Fails closed as theirs does, and takes no exclusion.
export async function boxProgramProblems(repoRoot: string, now: Date, times: BoxProgramTimes): Promise<string[]> {
  const age = { now, minimumMinutes: minimumReleaseAge(readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8")) };
  const dockerfile = readFileSync(join(repoRoot, BOX_IMAGE), "utf8");
  const found = await Promise.all(
    BOX_PROGRAMS.flatMap(({ versionArg, npm, files }) => {
      const version = pinnedVersion(dockerfile, versionArg);
      const checks = [
        { what: `${versionArg} ${version}`, problem: timeProblem(times.published(npm, version), { event: "published", source: `npm's ${npm}` }, age) },
        ...files(version).map((file) => ({ what: file, problem: timeProblem(times.changed(file), { event: "last changed", source: "its host" }, age) })),
      ];
      return checks.map(async ({ what, problem }) => ({ what, problem: await problem }));
    }),
  );
  return found.flatMap(({ what, problem }) => (problem === undefined ? [] : [`${BOX_IMAGE}: ${what} ${problem}`]));
}

// The crates of each workspace whose lockfile exists, read as `cargoLockCrates` reads them.
function lockedWorkspaces(repoRoot: string, workspaces: readonly CargoWorkspace[]): { readonly workspace: CargoWorkspace; readonly crates: LockedCrate[] }[] {
  return workspaces
    .filter((workspace) => existsSync(join(repoRoot, lockPath(workspace))))
    .map((workspace) => ({ workspace, crates: cargoLockCrates(readFileSync(join(repoRoot, lockPath(workspace)), "utf8"), lockPath(workspace)) }));
}

export async function cargoReleaseAgeProblems(
  repoRoot: string,
  now: Date,
  fetchIndexFile: FetchIndexFile,
  workspaces: readonly CargoWorkspace[] = CARGO_WORKSPACES,
): Promise<string[]> {
  const minimumMinutes = minimumReleaseAge(readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8"));
  const allowlist = readFileSync(join(repoRoot, ALLOWLIST_PATH), "utf8");
  const found = await Promise.all(
    lockedWorkspaces(repoRoot, workspaces).map(({ workspace, crates }) =>
      releaseAgeProblems(crates, {
        lockPath: lockPath(workspace),
        now,
        minimumMinutes,
        exclude: parseCargoAgeExclude(allowlist, workspace.ageExclude),
        excludeSection: workspace.ageExclude,
        fetchIndexFile,
      }),
    ),
  );
  return found.flat();
}

// Everything but the release age of crates and of the box's programs, which needs the network: offline, so tests can run it on this repository.
export function depsProblems(repoRoot: string): string[] {
  const allowlist = readFileSync(join(repoRoot, ALLOWLIST_PATH), "utf8");
  const allowed = parseAllowlist(allowlist);
  const found = [...allowed].filter(isDenied).map((name) => `${ALLOWLIST_PATH}: ${name} is on the denylist in tools/src/deps-check.ts`);
  for (const path of workspaceManifests(repoRoot)) {
    found.push(...manifestProblems(path, JSON.parse(readFileSync(join(repoRoot, path), "utf8")), allowed));
  }
  found.push(...lockfileProblems(lockfilePackageNames(readFileSync(join(repoRoot, "pnpm-lock.yaml"), "utf8"))));
  const python = parsePythonAllowlist(allowlist);
  for (const path of PYTHON_REQUIREMENTS.filter((file) => existsSync(join(repoRoot, file)))) {
    found.push(...requirementsProblems(path, readFileSync(join(repoRoot, path), "utf8"), python));
  }
  found.push(...cargoProblems(repoRoot));
  return found;
}

// The crates' allowlist and sources, offline, for `workspaces` (every one by default), and every workspace's release-age exclusions against
// its own lockfile, whichever workspaces are checked; a workspace whose lockfile isn't here (a copy of crypto/ alone) has none to check.
export function cargoProblems(repoRoot: string, workspaces: readonly CargoWorkspace[] = CARGO_WORKSPACES): string[] {
  const allowlist = readFileSync(join(repoRoot, ALLOWLIST_PATH), "utf8");
  const found = lockedWorkspaces(repoRoot, workspaces).flatMap(({ workspace, crates }) =>
    cargoLockProblems(
      crates,
      parseCargoAllowlist(allowlist, workspace.section),
      new Set([...workspaceMemberNames(repoRoot, workspace), ...linkedNames(repoRoot, workspace)]),
      workspace,
    ),
  );
  for (const { workspace, crates } of lockedWorkspaces(repoRoot, CARGO_WORKSPACES)) {
    found.push(...cargoAgeExcludeProblems(parseCargoAgeExclude(allowlist, workspace.ageExclude), crates, lockPath(workspace), workspace.ageExclude));
  }
  return found;
}

async function readStdin(): Promise<string> {
  process.stdin.setEncoding("utf8");
  let text = "";
  for await (const chunk of process.stdin) {
    text += String(chunk);
  }
  return text;
}

// What each mode checks, and the line it prints when everything passes; rust.sh goes on only on that line.
type Mode = "all" | "box" | "cargo" | "cargo-metadata";
function passed(mode: Mode, workspace: CargoWorkspace): string {
  switch (mode) {
    case "all":
      return `deps:check: every dependency is on ${ALLOWLIST_PATH}, the lockfile holds no denied package, and every crate is past the release age.`;
    case "box":
      return `deps:check: Claude Code and Codex, and every file of theirs ${BOX_IMAGE} downloads, are past the release age.`;
    case "cargo":
      return `deps:check: every crate in ${lockPath(workspace)} is on ${ALLOWLIST_PATH}, comes from crates.io, isn't yanked and is past the release age.`;
    case "cargo-metadata": {
      const linked = Object.keys(workspace.linked ?? {});
      const outside =
        linked.length === 0 ? "no path crate outside the workspace" : `no path crate outside the workspace but the ones it links (${linked.join(", ")})`;
      return `deps:check: cargo resolves only the crates ${lockPath(workspace)} holds as read here, and ${outside}.`;
    }
  }
}

async function modeProblems(mode: Mode, workspace: CargoWorkspace, repoRoot: string): Promise<string[]> {
  if (mode === "cargo-metadata") {
    const path = lockPath(workspace);
    const crates = cargoLockCrates(readFileSync(join(repoRoot, path), "utf8"), path);
    return metadataProblems(JSON.parse(await readStdin()), crates, path, linkedManifests(repoRoot, workspace));
  }
  if (mode === "box") {
    return await boxProgramProblems(repoRoot, new Date(), vendorTimes());
  }
  const workspaces = mode === "cargo" ? [workspace] : CARGO_WORKSPACES;
  const offline = mode === "cargo" ? cargoProblems(repoRoot, workspaces) : depsProblems(repoRoot);
  return [...offline, ...(await cargoReleaseAgeProblems(repoRoot, new Date(), cratesIoIndex(), workspaces))];
}

// `deps-check.ts box` checks only the browser box's pinned programs, which no other mode does: it asks other hosts, so CI runs it only when its
// answer can have changed and in the full runs (tools/src/ci/changes.ts, BOX_PINS_INPUTS).
// `deps-check.ts cargo [<workspace>]` checks only a workspace's crates (crypto/'s by default), as the Rust job does before it fetches
// anything. `deps-check.ts cargo-metadata [<workspace>]` reads `cargo metadata` output on stdin and checks it against that Cargo.lock, as
// the Rust job does after the fetch, before anything compiles. A workspace is named by its folder, as CARGO_WORKSPACES lists it.
async function main(args: readonly string[]): Promise<number> {
  // A host whose IPv6 route is dead (a default route with no reach) otherwise stalls every index read until the timeout.
  setDefaultResultOrder("ipv4first");
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  const [mode = "all", dir = CRYPTO_WORKSPACE.dir, ...rest] = args;
  const workspace = CARGO_WORKSPACES.find((each) => each.dir === dir);
  const known = mode === "cargo" || mode === "cargo-metadata" || (mode === "all" && args.length === 0) || (mode === "box" && args.length === 1);
  if (rest.length > 0 || !known || workspace === undefined) {
    console.error(`usage: node tools/src/deps-check.ts [box | cargo | cargo-metadata] [${CARGO_WORKSPACES.map((each) => each.dir).join(" | ")}]`);
    return 2;
  }
  const found = await modeProblems(mode, workspace, repoRoot);
  if (found.length === 0) {
    console.log(passed(mode, workspace));
    return 0;
  }
  for (const problem of found) {
    console.error(`deps:check: ${problem}`);
  }
  console.error(`${found.length} problem(s). A new dependency needs an entry in ${ALLOWLIST_PATH}, reviewed like any other change.`);
  return 1;
}

// Node before 24.2 has no import.meta.main: there the check runs rather than skipping, as the Rust job's Node is set only by .nvmrc.
if (import.meta.main !== false) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`deps:check: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
