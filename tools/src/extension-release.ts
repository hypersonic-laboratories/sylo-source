// The Chrome extension's releases (docs/ops/extension-release.md): staging's by .github/workflows/extension-release.yml, production's by
// .github/workflows/extension-production.yml, which the production release calls. Which version is next, whether a change needs a bump, whether a zip
// is the environment's store build, and the Chrome Web Store upload. The workflows do the building; this holds the decisions and the store's API, so
// they are tested.
//
//   node tools/src/extension-release.ts check-bump <before> <after>   fails when <after> changes what the store build ships while the manifest still
//                                                                     carries a version that is already published (its tag exists, staging's or
//                                                                     production's). Reads GH_TOKEN, GITHUB_REPOSITORY. Exits 3, not 1, when
//                                                                     GitHub gave no answer on a tag, so prepush can tell that from a verdict.
//   node tools/src/extension-release.ts plan [--env <environment>]    prints version=<manifest version>, published=true|false (the environment's tag
//                                                                     exists) and hold=<reason, or empty> (a hold is a note in docs/ops/release-order.md,
//                                                                     which binds every environment); for production also staging-published=true|false.
//                                                                     Staging's when no environment is named. Reads GH_TOKEN, GITHUB_REPOSITORY.
//   node tools/src/extension-release.ts verify <zip> --env <environment>
//                                                                     fails unless the zip's own manifest is the environment's store build: its name, the
//                                                                     checkout's version, the environment's web app alone, no host permission.
//   node tools/src/extension-release.ts publish <zip> [--soft] [--env <environment>]
//                                                                     uploads the zip to the environment's store item (staging's unless --env says
//                                                                     another) and submits it for publishing, or finds the store already has the
//                                                                     version and does nothing twice. Before the zip or a credential is read it refuses
//                                                                     a run its environment's release does not make: production's only from a pushed
//                                                                     prod-* tag, staging's only from main. Then it verifies the zip as `verify` does. A
//                                                                     version still in review is published=false: staging's run by hand fails, and
//                                                                     production's is a summary line, as the next release tries again. With --soft
//                                                                     (staging's alone) a store refusal is a summary line and published=false, never a
//                                                                     failure. Reads CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN and
//                                                                     CWS_PUBLISHER_ID; none is ever printed.
//
// "Published" means the environment's tag `<prefix><version>` exists (`tagPrefixFor`): the workflow makes it once the store has taken the version, so
// the repository itself says which versions have gone out to which item. A version nobody has published yet can change as often as it likes before it does.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";
import type * as deployments from "@sylo/protocol/deployments";
import type * as extensionStore from "@sylo/protocol/extension-store";

// The plan and the bump check run before any install, so the tables are loaded from their own files, which Node reads as they are.
const STORE_TABLE = new URL("../../packages/protocol/src/extension-store.ts", import.meta.url).href;
const DEPLOYMENT_TABLE = new URL("../../packages/protocol/src/deployments.ts", import.meta.url).href;
const { extensionStoreId } = (await import(STORE_TABLE)) as typeof extensionStore;
const { PRODUCTION_APP_ORIGIN, STAGING_APP_ORIGIN } = (await import(DEPLOYMENT_TABLE)) as typeof deployments;

const MANIFEST = "apps/extension/manifest.json";

export class ReleaseError extends Error {
  override readonly name = "ReleaseError";
  /** The tool's exit status for it. */
  readonly exit: number = 1;
}

/**
 * GitHub said neither yes nor no about a tag: no answer within the time, or a status other than 200 and 404. It exits 3, apart from 1 (a change that
 * needs a bump, or any other error), so prepush can skip the check rather than fail a push on a network it doesn't have.
 */
export class GitHubUnanswered extends ReleaseError {
  override readonly exit = 3;
}

/** The environments a store build is released for, and the one a release publishes to when none is named: the one extension-release.yml publishes. */
export const STORE_ENVIRONMENTS: readonly string[] = ["staging", "production"];
export const DEFAULT_STORE_ENVIRONMENT = "staging";

/** Each environment's tags, `<prefix><version>`. Staging's are the ones the releases have always made; no `extension-v*` pattern matches production's. */
const TAG_PREFIXES: Readonly<Record<string, string>> = { staging: "extension-v", production: "extension-production-v" };
/** The name each environment's store build carries (`extensionName` in apps/extension/build.mjs). */
const STORE_NAMES: Readonly<Record<string, string>> = { staging: "Sylo Staging", production: "Sylo" };
/** The web app each environment's store build answers, and no other (`appOrigins` in apps/extension/src/app-origins.ts). */
const APP_ORIGINS: Readonly<Record<string, string>> = { staging: STAGING_APP_ORIGIN, production: PRODUCTION_APP_ORIGIN };

function storeEnvironment(environment: string): string {
  if (!STORE_ENVIRONMENTS.includes(environment)) {
    throw new ReleaseError(`"${environment}" is not an environment a store build is released for: ${STORE_ENVIRONMENTS.join(" or ")}`);
  }
  return environment;
}

/**
 * The environment's Web Store item (the id Chrome shows, and the one its backend answers with CORS, apps/api/src/cors.ts); not a secret.
 * Each environment has its own, and one with none is refused: a build that pairs with it is never uploaded to another's item.
 */
export function storeItemFor(environment: string): string {
  const id = extensionStoreId(storeEnvironment(environment));
  if (id === undefined) {
    throw new ReleaseError(
      `${environment} has no Chrome Web Store item, so nothing is published for it: its id goes in packages/protocol/src/extension-store.ts first (docs/ops/extension-release.md)`,
    );
  }
  return id;
}

/** The prefix of the environment's tags. */
export function tagPrefixFor(environment: string): string {
  return TAG_PREFIXES[storeEnvironment(environment)] ?? "";
}

/** `X.Y.Z`, each a plain number: what a Web Store version and our tags are. */
export function parseVersion(text: string): readonly [number, number, number] {
  const found = text.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  if (found === null) {
    throw new ReleaseError(`"${text}" is not a version X.Y.Z`);
  }
  return [Number(found[1]), Number(found[2]), Number(found[3])];
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let at = 0; at < 3; at++) {
    const difference = (a[at] ?? 0) - (b[at] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

/**
 * Whether a changed path is part of what the Web Store zip ships: the extension's sources, pages, icons, manifest and build script. Its tests, config and
 * notes ship nothing. What the sources import from other packages (the protocol, the crypto module, the box's broker, the app's pairing code) is not named
 * here, so a change there is judged at release time by the build id, not by this list.
 */
export function shipsInStoreZip(path: string): boolean {
  if (!path.startsWith("apps/extension/")) {
    return false;
  }
  const inside = path.slice("apps/extension/".length);
  return (
    inside === "manifest.json" ||
    inside === "build.mjs" ||
    inside === "package.json" ||
    inside === "popup.html" ||
    inside === "popup.css" ||
    inside === "welcome.html" ||
    inside.startsWith("icons/") ||
    (inside.startsWith("src/") && !/\.(test|d)\.ts$/.test(inside))
  );
}

export interface BumpInput {
  readonly baseVersion: string;
  readonly headVersion: string;
  readonly changed: readonly string[];
  /**
   * The tag that says the base's version has gone to a store item, staging's or production's, or undefined when neither exists. Either counts: a
   * version one item took is never given other contents under the same number.
   */
  readonly publishedAs: () => Promise<string | undefined>;
}

/** The problem with this change, or undefined when it is fine. */
export async function bumpProblem(input: BumpInput): Promise<string | undefined> {
  const order = compareVersions(input.headVersion, input.baseVersion);
  if (order < 0) {
    return `the extension's version goes down, from ${input.baseVersion} to ${input.headVersion}`;
  }
  if (order > 0) {
    return undefined;
  }
  const shipped = input.changed.filter(shipsInStoreZip);
  if (shipped.length === 0) {
    return undefined;
  }
  const tag = await input.publishedAs();
  if (tag === undefined) {
    return undefined;
  }
  return `${shipped.length} file(s) the store build ships changed (${shipped.slice(0, 3).join(", ")}${shipped.length > 3 ? ", ..." : ""}), but ${input.baseVersion} is already published (tag ${tag}): raise "version" in ${MANIFEST}. docs/ops/release-order.md says which builds must be live before an app that needs the new one.`;
}

export function manifestVersion(manifestText: string): string {
  const version = (JSON.parse(manifestText) as { version?: unknown }).version;
  if (typeof version !== "string") {
    throw new ReleaseError(`${MANIFEST} has no version`);
  }
  parseVersion(version);
  return version;
}

const RELEASE_ORDER = "docs/ops/release-order.md";
const HOLD = /^<!--\s*extension-hold\s+(\d+\.\d+\.\d+):\s*([^\r\n]*?)\s*-->\s*$/gm;

/**
 * The reason the extension at this version must wait, from a note in docs/ops/release-order.md of the form `<!-- extension-hold 0.1.6: why -->`, or
 * undefined. The note names its version, so it lapses on its own once the version is bumped. A release refuses while one stands, in every environment.
 */
export function holdFor(releaseOrderText: string, version: string): string | undefined {
  parseVersion(version);
  for (const found of releaseOrderText.matchAll(HOLD)) {
    if (found[1] === version) {
      return (found[2] ?? "").replace(/[^\x20-\x7e]/g, "") || "no reason given";
    }
  }
  return undefined;
}

export interface Api {
  readonly repository: string;
  readonly token: string;
}

function gitHubApi(env: NodeJS.ProcessEnv): Api {
  const repository = env.GITHUB_REPOSITORY ?? "";
  const token = env.GH_TOKEN ?? "";
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository) || token === "") {
    throw new ReleaseError("GITHUB_REPOSITORY (owner/name) and GH_TOKEN must be set");
  }
  return { repository, token };
}

/** Whether the environment's tag for the version exists: 200 yes, 404 no; anything else is an error, never a guess. */
export async function tagExists(api: Api, environment: string, version: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  parseVersion(version);
  const tag = `${tagPrefixFor(environment)}${version}`;
  let response: Response;
  try {
    response = await fetcher(`https://api.github.com/repos/${api.repository}/git/ref/tags/${tag}`, {
      headers: { authorization: `Bearer ${api.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (cause) {
    throw new GitHubUnanswered(`GitHub could not be asked whether ${tag} exists`, { cause });
  }
  if (response.status === 200) {
    return true;
  }
  if (response.status === 404) {
    return false;
  }
  throw new GitHubUnanswered(`GitHub answered ${response.status} when asked whether ${tag} exists`);
}

/** The first tag of the version's that exists, staging's then production's, or undefined when the version has gone to no item. */
export async function publishedTag(api: Api, version: string, fetcher: typeof fetch = fetch): Promise<string | undefined> {
  for (const environment of STORE_ENVIRONMENTS) {
    if (await tagExists(api, environment, version, fetcher)) {
      return `${tagPrefixFor(environment)}${version}`;
    }
  }
  return undefined;
}

function showFile(commit: string): string {
  try {
    return git("show", `${commit}:${MANIFEST}`);
  } catch (cause) {
    throw new ReleaseError(`${MANIFEST} is not in ${commit.slice(0, 9)}: the extension's manifest is not added or deleted by a change`, { cause });
  }
}

const git = (...args: string[]): string => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// ---- the zip a release uploads, read as the store reads it ----

/** No entry of a store zip comes near this: a manifest is a few kilobytes, and the crypto module a few megabytes. */
const MAX_ENTRY = 64 * 1024 * 1024;

interface ZipEntry {
  readonly name: string;
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly offset: number;
}

const unreadable = (why: string): never => {
  throw new ReleaseError(`the zip is not one this release reads: ${why}`);
};

/** Where the zip's central directory starts, how many entries it lists, and where it ends (its end record), from the end record found last in the file. */
function centralDirectory(zip: Uint8Array, view: DataView): { readonly start: number; readonly count: number; readonly end: number } {
  let end = -1;
  for (let at = zip.byteLength - 22; at >= Math.max(0, zip.byteLength - 22 - 0xffff) && end === -1; at--) {
    end = view.getUint32(at, true) === 0x06054b50 ? at : -1;
  }
  if (end === -1) {
    return unreadable("no end of its central directory");
  }
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const start = view.getUint32(end + 16, true);
  if (view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0 || view.getUint16(end + 8, true) !== count) {
    return unreadable("it spans more than one disk");
  }
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff || start + size > end) {
    return unreadable("its central directory is zip64 or runs past the file");
  }
  return { start, count, end };
}

/** The directory entry at `at`, and where the next one starts. */
function directoryEntry(zip: Uint8Array, view: DataView, at: number, end: number): { readonly entry: ZipEntry; readonly next: number } {
  if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) {
    return unreadable("an entry is not where its directory says");
  }
  const nameLength = view.getUint16(at + 28, true);
  const next = at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  if (next > end) {
    return unreadable("an entry runs past the directory");
  }
  const entry: ZipEntry = {
    name: new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength)),
    flags: view.getUint16(at + 8, true),
    method: view.getUint16(at + 10, true),
    crc: view.getUint32(at + 16, true),
    compressedSize: view.getUint32(at + 20, true),
    size: view.getUint32(at + 24, true),
    offset: view.getUint32(at + 42, true),
  };
  return { entry, next };
}

/**
 * Why an entry's name could be read as another file than the one checked, or undefined: a backslash (a folder on some unzippers), a path from the root,
 * an empty, `.` or `..` segment, or another case of the top `manifest.json` (the same file on a filesystem that ignores case).
 */
function nameProblem(name: string): string | undefined {
  if (name.includes("\\")) {
    return "has a backslash";
  }
  const segments = name.split("/");
  if ((name.endsWith("/") ? segments.slice(0, -1) : segments).some((segment) => segment === "" || segment === "." || segment === "..")) {
    return "starts at the root or has an empty, . or .. segment";
  }
  return name !== "manifest.json" && name.toLowerCase() === "manifest.json" ? "is manifest.json in another case" : undefined;
}

/**
 * The entries a zip's central directory lists, which is where an unzipper finds them. A zip this cannot read plainly (more than one disk, zip64, an
 * encrypted entry, a name listed twice or one another reader could take for another file, a directory that runs past the file) is refused rather
 * than guessed at.
 */
export function zipEntries(zip: Uint8Array): ZipEntry[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const { start, count, end } = centralDirectory(zip, view);
  const entries: ZipEntry[] = [];
  let at = start;
  for (let index = 0; index < count; index++) {
    const { entry, next } = directoryEntry(zip, view, at, end);
    const problem = nameProblem(entry.name);
    if (problem !== undefined) {
      return unreadable(`the entry ${JSON.stringify(entry.name)} ${problem}`);
    }
    if ((entry.flags & 1) !== 0) {
      return unreadable(`${entry.name} is encrypted`);
    }
    if (entries.some((other) => other.name === entry.name)) {
      return unreadable(`${entry.name} is listed twice`);
    }
    entries.push(entry);
    at = next;
  }
  return entries;
}

/** The bytes of the zip's entry `name`, checked against its directory entry and its CRC; undefined when the zip has none of that name. */
export function zipEntry(zip: Uint8Array, name: string): Uint8Array | undefined {
  const entry = zipEntries(zip).find((candidate) => candidate.name === name);
  if (entry === undefined) {
    return undefined;
  }
  const fail = (why: string): never => {
    throw new ReleaseError(`the zip's ${name} cannot be read: ${why}`);
  };
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const local = entry.offset;
  if (local + 30 > zip.byteLength || view.getUint32(local, true) !== 0x04034b50) {
    return fail("its local header is not where the directory says");
  }
  const nameLength = view.getUint16(local + 26, true);
  if (new TextDecoder().decode(zip.subarray(local + 30, local + 30 + nameLength)) !== name) {
    return fail("its local header names another file");
  }
  const data = local + 30 + nameLength + view.getUint16(local + 28, true);
  if (data + entry.compressedSize > zip.byteLength || entry.size > MAX_ENTRY) {
    return fail("it runs past the file");
  }
  const stored = zip.subarray(data, data + entry.compressedSize);
  let bytes: Uint8Array;
  if (entry.method === 0) {
    bytes = stored;
  } else if (entry.method === 8) {
    try {
      bytes = inflateRawSync(stored, { maxOutputLength: MAX_ENTRY });
    } catch (cause) {
      throw new ReleaseError(`the zip's ${name} cannot be read: it does not inflate`, { cause });
    }
  } else {
    return fail(`compression method ${entry.method}`);
  }
  if (bytes.byteLength !== entry.size || crc32(bytes) !== entry.crc) {
    return fail("its size or CRC is not the directory's");
  }
  return bytes;
}

/**
 * Throws unless the zip is the environment's store build of this version, read from the zip's own manifest: the environment's name, the checkout's version,
 * `externally_connectable` naming exactly the environment's web app from the deployment table, no host permission, no self-reload (no `alarms`, no
 * `build.json`). So a slip in a workflow never sends a staging zip to production's item, nor the reverse.
 */
export function verifyStoreZip(zip: Uint8Array, environment: string, version: string): void {
  storeItemFor(environment);
  parseVersion(version);
  const names = zipEntries(zip).map((entry) => entry.name);
  const text = zipEntry(zip, "manifest.json");
  if (text === undefined) {
    throw new ReleaseError(`the zip has no manifest.json at its top (${names.length} entries), so it is no extension`);
  }
  let manifest: { [key: string]: unknown };
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(text)) as { [key: string]: unknown };
  } catch (cause) {
    throw new ReleaseError("the zip's manifest.json is not JSON", { cause });
  }
  const expected = { matches: [`${APP_ORIGINS[environment]}/*`] };
  const hosts = manifest.host_permissions;
  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  const problems = [
    manifest.name === STORE_NAMES[environment] ? undefined : `its name is ${JSON.stringify(manifest.name)}, not ${JSON.stringify(STORE_NAMES[environment])}`,
    manifest.version === version ? undefined : `its version is ${JSON.stringify(manifest.version)}, not the checkout's ${version}`,
    JSON.stringify(manifest.externally_connectable) === JSON.stringify(expected)
      ? undefined
      : `its externally_connectable is ${JSON.stringify(manifest.externally_connectable)}, not ${JSON.stringify(expected)}`,
    hosts === undefined || (Array.isArray(hosts) && hosts.length === 0) ? undefined : "it asks for host permissions",
    permissions.includes("alarms") ? "it asks for alarms, which only a self-reloading build does" : undefined,
    names.includes("build.json") ? "it carries build.json, which only a self-reloading build does" : undefined,
  ].filter((problem) => problem !== undefined);
  if (problems.length > 0) {
    throw new ReleaseError(`the zip is not ${environment}'s store build of ${version}: ${problems.join("; ")}`);
  }
}

/**
 * Throws unless this run is one its environment's release makes, read from the runner's own variables: production's item only from a pushed release tag
 * `prod-*` (the production release, deploy.yml), staging's only from main. It stops a slip in a workflow; a change to this file on main can remove it,
 * and the release team's read of what changed (tools/src/ci/release-review.ts) is what sees that.
 */
export function refuseRef(environment: string, env: NodeJS.ProcessEnv): void {
  storeEnvironment(environment);
  const ref = env.GITHUB_REF ?? "";
  const event = env.GITHUB_EVENT_NAME ?? "";
  if (environment === "production" && !(event === "push" && /^refs\/tags\/prod-[^/\s]+$/.test(ref))) {
    throw new ReleaseError(`production's item takes a release only from a pushed prod-* tag, not ${event || "no event"} on ${ref || "no ref"}`);
  }
  if (environment === "staging" && ref !== "refs/heads/main") {
    throw new ReleaseError(`staging's item takes a release only from main, not ${ref || "no ref"}`);
  }
}

// Chrome Web Store API v2. The access token is made from the refresh token for this call alone and held only in this process.
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const STORE_API = "https://chromewebstore.googleapis.com";
const SCOPE = "https://www.googleapis.com/auth/chromewebstore";

export interface StoreCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly refreshToken: string;
  readonly publisherId: string;
}

export function storeCredentials(env: NodeJS.ProcessEnv): StoreCredentials {
  const read = (name: string): string => {
    const value = env[name] ?? "";
    if (value === "") {
      throw new ReleaseError(`${name} is not set (docs/ops/extension-release.md, "What the code owner creates")`);
    }
    return value;
  };
  const credentials = {
    clientId: read("CWS_CLIENT_ID"),
    clientSecret: read("CWS_CLIENT_SECRET"),
    refreshToken: read("CWS_REFRESH_TOKEN"),
    publisherId: read("CWS_PUBLISHER_ID"),
  };
  if (!/^[A-Za-z0-9_-]+$/.test(credentials.publisherId)) {
    throw new ReleaseError("CWS_PUBLISHER_ID is not a publisher id");
  }
  return credentials;
}

async function accessToken(credentials: StoreCredentials, fetcher: typeof fetch): Promise<string> {
  const response = await fetcher(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: "refresh_token",
      scope: SCOPE,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  // Google's error body names the cause (invalid_grant, invalid_client) and holds no credential, but only its code is said here.
  const body = (await response.json().catch(() => ({}))) as { access_token?: unknown; error?: unknown };
  if (!response.ok || typeof body.access_token !== "string") {
    throw new ReleaseError(`Google refused the refresh token (${response.status} ${typeof body.error === "string" ? body.error : "no reason given"})`);
  }
  return body.access_token;
}

interface Revision {
  readonly state?: string;
  readonly distributionChannels?: ReadonlyArray<{ readonly crxVersion?: string }>;
}

interface StoreStatus {
  readonly uploadState?: string;
  readonly lastAsyncUploadState?: string;
  readonly crxVersion?: string;
  readonly submittedItemRevisionStatus?: Revision;
  readonly publishedItemRevisionStatus?: Revision;
}

class StoreError extends ReleaseError {
  readonly body: string;
  constructor(message: string, body: string) {
    super(message);
    this.body = body;
  }
}

async function storeCall(token: string, url: string, init: RequestInit, fetcher: typeof fetch): Promise<StoreStatus> {
  const response = await fetcher(url, {
    ...init,
    headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new StoreError(
      `the Web Store answered ${response.status} to ${init.method ?? "GET"} ${new URL(url).pathname.split("/").at(-1)}: ${text.slice(0, 300)}`,
      text,
    );
  }
  return text === "" ? {} : (JSON.parse(text) as StoreStatus);
}

/** What publishing did: `submitted` went up now; `already-submitted` and `already-published` found the store holding this very version; `waiting` found another one in review. */
export type PublishOutcome = "submitted" | "already-submitted" | "already-published" | "waiting";

export interface PublishOptions {
  /** The item the zip goes to: the one of the environment the zip was built for (`storeItemFor`). */
  readonly itemId: string;
  readonly fetcher?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
}

const versionsOf = (revision: Revision | undefined): string[] =>
  (revision?.distributionChannels ?? []).flatMap((channel) => (channel.crxVersion === undefined ? [] : [channel.crxVersion]));

/** A store answer that says the item has a submission in review, whatever the call. */
const PENDING_REVIEW = /pending[ _-]?review|in review/i;

/**
 * Makes the store hold the expected version, once. It asks first: the version already in review or live is left alone, and another version still in
 * review is waited for (`waiting`, nothing uploaded). Otherwise it uploads the zip, waits until the store has processed it, and submits it.
 */
export async function publishZip(zip: Uint8Array, expectedVersion: string, credentials: StoreCredentials, options: PublishOptions): Promise<PublishOutcome> {
  parseVersion(expectedVersion);
  const fetcher = options.fetcher ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const item = `publishers/${credentials.publisherId}/items/${options.itemId}`;
  const token = await accessToken(credentials, fetcher);
  const fetchStatus = () => storeCall(token, `${STORE_API}/v2/${item}:fetchStatus`, { method: "GET" }, fetcher);
  const submit = () => storeCall(token, `${STORE_API}/v2/${item}:publish`, { method: "POST" }, fetcher);
  // A review that began between the question and the call refuses the call; that is waiting, not a failure.
  const orWaiting = async (call: () => Promise<unknown>): Promise<"waiting" | undefined> => {
    try {
      await call();
      return undefined;
    } catch (error) {
      if (error instanceof StoreError && PENDING_REVIEW.test(error.body)) {
        return "waiting";
      }
      throw error;
    }
  };

  const known = decideFromStatus(await fetchStatus(), expectedVersion);
  if (known === "submit-only") {
    // Uploaded and approved but never submitted for publishing (an earlier run stopped between the two calls): submit it.
    return (await orWaiting(submit)) ?? "submitted";
  }
  if (known !== undefined) {
    return known;
  }

  let status: StoreStatus = {};
  const refused = await orWaiting(async () => {
    status = await storeCall(
      token,
      `${STORE_API}/upload/v2/${item}:upload`,
      { method: "POST", body: zip, headers: { "content-type": "application/zip" } },
      fetcher,
    );
  });
  if (refused !== undefined) {
    return refused;
  }
  await settleUpload(status, fetchStatus, sleep);
  return (await orWaiting(submit)) ?? "submitted";
}

/** Waits until the store has processed the upload; throws unless it took it. */
async function settleUpload(first: StoreStatus, fetchStatus: () => Promise<StoreStatus>, sleep: (ms: number) => Promise<void>): Promise<void> {
  let status = first;
  for (let attempt = 0; status.uploadState === "IN_PROGRESS"; attempt++) {
    if (attempt >= 30) {
      throw new ReleaseError("the Web Store was still processing the upload after five minutes");
    }
    await sleep(10_000);
    status = await fetchStatus();
    const state = status.lastAsyncUploadState ?? status.uploadState;
    status = state === undefined ? {} : { uploadState: state };
  }
  if (status.uploadState !== "SUCCEEDED" && status.uploadState !== "SUCCESS") {
    throw new ReleaseError(`the Web Store did not take the upload (${status.uploadState ?? "no state"})`);
  }
}

/** What the store's own status already settles about the version, or undefined when it must be uploaded. */
function decideFromStatus(before: StoreStatus, expectedVersion: string): PublishOutcome | "submit-only" | undefined {
  const submitted = before.submittedItemRevisionStatus;
  const mine = versionsOf(submitted).includes(expectedVersion);
  if (submitted?.state === "PENDING_REVIEW") {
    return mine ? "already-submitted" : "waiting";
  }
  if (submitted?.state === "STAGED" && mine) {
    return "submit-only";
  }
  return versionsOf(before.publishedItemRevisionStatus).includes(expectedVersion) ? "already-published" : undefined;
}

/** Who tries again after a version is not published now: staging's next native build, or production's next release. */
const NEXT_TRY: Readonly<Record<string, string>> = { staging: "The next native build tries again.", production: "The next production release tries again." };

/** The line the run's summary carries for what publishing did; `published` is whether the store now holds the version (so it is tagged). */
export function describeOutcome(outcome: PublishOutcome, version: string, environment: string): { readonly published: boolean; readonly line: string } {
  const item = `${storeEnvironment(environment)}'s item`;
  switch (outcome) {
    case "submitted":
      return { published: true, line: `The Web Store took ${version} for ${item} and has it in review.` };
    case "already-submitted":
      return { published: true, line: `The Web Store already has ${version} in review for ${item}: nothing uploaded again.` };
    case "already-published":
      return { published: true, line: `The Web Store already serves ${version} on ${item}: nothing uploaded again.` };
    case "waiting":
      return {
        published: false,
        line: `The Web Store still has another version in review on ${item}, so ${version} was not uploaded. ${NEXT_TRY[environment]}`,
      };
  }
}

export interface PublishRun {
  readonly soft: boolean;
  /** The environment the zip was built for, whose item takes it. */
  readonly environment: string;
  readonly fetcher?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The checkout's own extension manifest's version: the one a release publishes. */
function checkoutVersion(): string {
  return manifestVersion(readFileSync(fileURLToPath(new URL(`../../${MANIFEST}`, import.meta.url)), "utf8"));
}

/**
 * Publishes the zip and says what happened. An environment with no item, a run its environment's release does not make, and a soft production
 * release are refused first, soft or not, before the zip or a credential is read. Then the zip is verified, the credentials read, and the store
 * asked. With `soft` (staging's alone), a refusal by the store or a zip that is not staging's store build is a summary line and published=false
 * instead of a failure. Production's `waiting` is published=false and exits 0: the next release tries again, and nothing else is left undone.
 */
export async function publishAndReport(zipPath: string, run: PublishRun, env: NodeJS.ProcessEnv): Promise<number> {
  const { soft, environment } = run;
  const itemId = storeItemFor(environment);
  if (soft && environment !== "staging") {
    throw new ReleaseError(`${environment}'s release is never soft: a store that refuses it fails the run`);
  }
  refuseRef(environment, env);
  const options: PublishOptions = {
    itemId,
    ...(run.fetcher === undefined ? {} : { fetcher: run.fetcher }),
    ...(run.sleep === undefined ? {} : { sleep: run.sleep }),
  };
  const version = checkoutVersion();
  const report = (published: boolean, line: string): void => {
    process.stderr.write(`${line}\n`);
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
    }
    if (env.GITHUB_OUTPUT) {
      appendFileSync(env.GITHUB_OUTPUT, `published=${published}\n`);
    }
  };
  try {
    const zip = readFileSync(zipPath);
    verifyStoreZip(zip, environment, version);
    const outcome = await publishZip(zip, version, storeCredentials(env), options);
    const { published, line } = describeOutcome(outcome, version, environment);
    report(published, line);
    return published || soft || (outcome === "waiting" && environment === "production") ? 0 : 1;
  } catch (error) {
    if (soft && error instanceof ReleaseError) {
      report(false, `Extension ${version} was not published: ${error.message}. ${NEXT_TRY[environment]}`);
      return 0;
    }
    throw error;
  }
}

export interface PlanSources {
  readonly api: Api;
  /** The checkout's manifest version. */
  readonly version: string;
  /** docs/ops/release-order.md's text, read only when the version is not published. */
  readonly releaseOrder: () => string;
  readonly fetcher?: typeof fetch;
}

/**
 * What a release for the environment does with the checkout's version: `published` when the environment's tag exists, and a `hold` that stands for the
 * version. Production's also says whether staging's item has had the version, which a production release does not wait for.
 */
export async function planFor(environment: string, sources: PlanSources): Promise<string> {
  const { api, version, fetcher } = sources;
  const published = await tagExists(api, environment, version, fetcher);
  const hold = published ? undefined : holdFor(sources.releaseOrder(), version);
  const lines = [`version=${version}`, `published=${published}`, `hold=${hold ?? ""}`];
  if (environment === "production") {
    lines.push(`staging-published=${await tagExists(api, "staging", version, fetcher)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** `plan`'s arguments: none (staging's) or `--env <environment>`; undefined for anything else. */
export function planArguments(rest: readonly string[]): { readonly environment: string } | undefined {
  if (rest.length === 0) {
    return { environment: DEFAULT_STORE_ENVIRONMENT };
  }
  const [flag, environment, ...more] = rest;
  return flag === "--env" && environment !== undefined && !environment.startsWith("--") && more.length === 0 ? { environment } : undefined;
}

/** `verify`'s arguments: the zip, then `--env <environment>`, which it always needs; undefined for anything else. */
export function verifyArguments(rest: readonly string[]): { readonly zip: string; readonly environment: string } | undefined {
  const [zip, flag, environment, ...more] = rest;
  if (zip === undefined || zip.startsWith("--") || flag !== "--env" || environment === undefined || environment.startsWith("--") || more.length > 0) {
    return undefined;
  }
  return { zip, environment };
}

/** `publish`'s arguments: the zip, then `--soft` and `--env <environment>` in either order, each once; undefined for anything else. */
export function publishArguments(rest: readonly string[]): { readonly zip: string; readonly soft: boolean; readonly environment: string } | undefined {
  const [zip, ...flags] = rest;
  if (zip === undefined || zip.startsWith("--")) {
    return undefined;
  }
  let soft = false;
  let environment: string | undefined;
  for (let at = 0; at < flags.length; at++) {
    const flag = flags[at];
    const value = flags[at + 1];
    if (flag === "--soft" && !soft) {
      soft = true;
    } else if (flag === "--env" && environment === undefined && value !== undefined && !value.startsWith("--")) {
      environment = value;
      at++;
    } else {
      return undefined;
    }
  }
  return { zip, soft, environment: environment ?? DEFAULT_STORE_ENVIRONMENT };
}

const USAGE =
  "usage: extension-release.ts check-bump <before> <after> | plan [--env <environment>] | verify <zip> --env <environment> | publish <zip> [--soft] [--env <environment>]\n";

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  const [verb, ...rest] = argv;
  try {
    if (verb === "check-bump" && rest.length === 2) {
      const [before, after] = rest as [string, string];
      const api = gitHubApi(env);
      const baseVersion = manifestVersion(showFile(before));
      const headVersion = manifestVersion(showFile(after));
      const changed = git("diff", "--name-only", before, after)
        .split("\n")
        .filter((line) => line !== "");
      const problem = await bumpProblem({ baseVersion, headVersion, changed, publishedAs: () => publishedTag(api, baseVersion) });
      if (problem !== undefined) {
        process.stderr.write(`::error::${problem}\n`);
        return 1;
      }
      process.stderr.write(`The extension's version is fine: ${baseVersion} to ${headVersion}.\n`);
      return 0;
    }
    const plan = verb === "plan" ? planArguments(rest) : undefined;
    if (plan !== undefined) {
      const sources: PlanSources = {
        api: gitHubApi(env),
        version: checkoutVersion(),
        releaseOrder: () => readFileSync(fileURLToPath(new URL(`../../${RELEASE_ORDER}`, import.meta.url)), "utf8"),
      };
      process.stdout.write(await planFor(plan.environment, sources));
      return 0;
    }
    const verify = verb === "verify" ? verifyArguments(rest) : undefined;
    if (verify !== undefined) {
      const version = checkoutVersion();
      verifyStoreZip(readFileSync(verify.zip), verify.environment, version);
      process.stderr.write(`The zip is ${verify.environment}'s store build of ${version}.\n`);
      return 0;
    }
    const publish = verb === "publish" ? publishArguments(rest) : undefined;
    if (publish !== undefined) {
      return await publishAndReport(publish.zip, { soft: publish.soft, environment: publish.environment }, env);
    }
    process.stderr.write(USAGE);
    return 2;
  } catch (error) {
    if (error instanceof ReleaseError) {
      process.stderr.write(`::error::${error.message}\n`);
      return error.exit;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
