// The record of every version ever published to the public mirror (apps/hub/mirror-record.json): for each, the SHA-256 of every file of its folder. It only grows.
// A version in the record is published: the Hub's tests refuse, before a change merges, any plan whose bytes differ from it (a change of an entry is a new
// `version`), so a rewrite never reaches the sync that follows the merge, and the sync publishes only what the record holds and the mirror lacks.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sha256 } from "./build.ts";
import type { MirrorKind } from "./mirror-address.ts";

export const RECORD_PATH = fileURLToPath(new URL("../mirror-record.json", import.meta.url));

/** One published version: its kind, id and version, and the SHA-256 of each of its files by name. */
export interface Published {
  readonly kind: MirrorKind;
  readonly id: string;
  readonly version: number;
  readonly files: { readonly [name: string]: string };
}

export interface PublishedRecord {
  readonly versions: readonly Published[];
}

/** The part of a mirror item the record needs. */
export interface Recordable {
  readonly kind: MirrorKind;
  readonly id: string;
  readonly version: number;
  readonly path: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

const HASH = /^[0-9a-f]{64}$/;
const keyOf = (item: { kind: string; id: string; version: number }): string => `${item.kind}/${item.id}/v${item.version}`;
const byKey = (a: Published, b: Published): number => keyOf(a).localeCompare(keyOf(b), "en", { numeric: true });

/** The record in `path`, checked in its shape: one entry per version, in order, every hash a SHA-256. An absent file is an empty record. */
export function readRecord(text: string | undefined): PublishedRecord {
  if (text === undefined) {
    return { versions: [] };
  }
  const parsed = JSON.parse(text) as PublishedRecord;
  const seen = new Set<string>();
  for (const each of parsed.versions) {
    const key = keyOf(each);
    if (seen.has(key) || ![...Object.values(each.files)].every((hash) => HASH.test(hash))) {
      throw new Error(`mirror-record.json: ${key} is given twice or holds a file that is not a SHA-256`);
    }
    seen.add(key);
  }
  if (parsed.versions.some((each, at) => at > 0 && byKey(parsed.versions[at - 1] as Published, each) >= 0)) {
    throw new Error("mirror-record.json: the versions are not in order");
  }
  return parsed;
}

export function loadRecord(path: string = RECORD_PATH): PublishedRecord {
  return readRecord(existsSync(path) ? readFileSync(path, "utf8") : undefined);
}

const hashes = (files: ReadonlyMap<string, Uint8Array>): { [name: string]: string } =>
  Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)).map(([name, bytes]) => [name, sha256(bytes)]));

/** What is wrong with one item against the record, or nothing: it is published with exactly these files, byte for byte, or it is new and unrecorded. */
export function recordProblem(item: Recordable, record: PublishedRecord): string | undefined {
  const published = record.versions.find((each) => keyOf(each) === keyOf(item));
  if (published === undefined) {
    return "is not in the record of published versions: run `pnpm --filter @sylo/hub mirror --record` and commit apps/hub/mirror-record.json";
  }
  const now = hashes(item.files);
  const names = new Set([...Object.keys(now), ...Object.keys(published.files)]);
  const differ = [...names].filter((name) => now[name] !== published.files[name]).sort();
  return differ.length === 0
    ? undefined
    : `was published and has changed (${differ.join(", ")}): a published version is never rewritten, so bump its \`version\` in entry.json to publish the change`;
}

/** The record with the items it lacks added, in order. A version already in it is never changed: that is a problem of the item, not a write. */
export function withItems(record: PublishedRecord, items: readonly Recordable[]): PublishedRecord {
  const added = items
    .filter((item) => !record.versions.some((each) => keyOf(each) === keyOf(item)))
    .map((item): Published => ({ kind: item.kind, id: item.id, version: item.version, files: hashes(item.files) }));
  return { versions: [...record.versions, ...added].sort(byKey) };
}

export const recordText = (record: PublishedRecord): string => `${JSON.stringify(record, undefined, 2)}\n`;

export function writeRecord(record: PublishedRecord, path: string = RECORD_PATH): void {
  writeFileSync(path, recordText(record));
}

/** Whether this is a CI run (the Node tests set `SYLO_TESTS`; GitHub sets `CI`), where a check that cannot compare must fail, not pass. */
// biome-ignore lint/style/noProcessEnv: the environment is the question, and a caller can pass its own.
export const inCi = (env: NodeJS.ProcessEnv = process.env): boolean => Boolean(env.SYLO_TESTS) || Boolean(env.CI);

const RECORD_IN_GIT = "apps/hub/mirror-record.json";

type Git = (...args: string[]) => string | undefined;

const gitIn =
  (cwd: string): Git =>
  (...args) => {
    try {
      return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return undefined;
    }
  };

/**
 * The revision whose record this checkout is held to. In CI it is the first parent alone: a pull request's checkout is the merge, so `HEAD^1` is `main`, and `main`'s
 * own is the commit before it; an `origin/main` there could be this very commit, which is no base at all. A shallow checkout (the `tests` job needs `fetch-depth: 2`) has
 * no first parent to read; the checkout leaves no credentials to fetch it with. Outside CI a merge is held to its first parent, anything else to `origin/main`.
 */
function baseRevision(git: Git, strict: boolean): string | undefined {
  // biome-ignore lint/security/noSecrets: a git revision, the second parent of a commit.
  const isMerge = git("rev-parse", "--verify", "--quiet", "HEAD^2^{commit}") !== undefined;
  const bases = strict ? ["HEAD^1"] : [...(isMerge ? ["HEAD^1"] : []), "origin/main"];
  return bases.find((each) => git("rev-parse", "--verify", "--quiet", `${each}^{commit}`) !== undefined);
}

/**
 * What a record gives up against the one `main` holds: a version that is gone or has other hashes.
 *
 * The record to compare with is `main`'s as this checkout merges into it (see `baseRevision`). A base with no record yet is an empty one (the first run, before the
 * record reaches `main`). With `strict` (a CI run, by default) a checkout that still has no base to read is a problem of its own, never a silent pass: a pull request
 * that rewrites a published version and edits the record to match would otherwise go through. Locally, with no base, there is nothing to say.
 *
 * Versions the base has that this branch lacks are only held against it once the branch contains the base: a branch cut before another one's additions merged is not at fault.
 */
export function rewrittenSince(record: PublishedRecord, cwd: string = fileURLToPath(new URL("..", import.meta.url)), strict: boolean = inCi()): string[] {
  const git = gitIn(cwd);
  const base = baseRevision(git, strict);
  if (base === undefined) {
    return strict ? ["no commit to compare the record of published versions with (is the checkout shallow? the tests job needs fetch-depth: 2)"] : [];
  }
  const present = git("ls-tree", "--full-tree", "--name-only", base, RECORD_IN_GIT);
  const before = present?.trim() ? git("show", `${base}:${RECORD_IN_GIT}`) : undefined;
  if (before === undefined) {
    // Listed as absent, the record is new: nothing to rewrite. A listing that failed, or a record the base lists but whose bytes cannot be read (a checkout without
    // its blobs, like `--filter=blob:none`), is a base that cannot be compared with.
    const unreadable = present === undefined || present.trim() !== "";
    return unreadable && strict ? [`the record of published versions cannot be read from ${base}`] : [];
  }
  const contains = base === "HEAD^1" || git("merge-base", "--is-ancestor", base, "HEAD") !== undefined;
  return readRecord(before).versions.flatMap((was) => {
    const now = record.versions.find((each) => keyOf(each) === keyOf(was));
    if (now === undefined) {
      return contains ? [`${keyOf(was)} is gone from the record of published versions`] : [];
    }
    return JSON.stringify(now.files) === JSON.stringify(was.files) ? [] : [`${keyOf(was)} has other hashes in the record than it was published with`];
  });
}
