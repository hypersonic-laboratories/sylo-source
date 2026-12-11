// Fixtures for the signer's tests: a community entry with a version and a report made to match it, and a forge and a history that say what a test wants them to.

import type { CommunityEntry, CommunityVersion, Kind } from "./community.ts";
import type { Forge, History, Pull } from "./publish.ts";
import { sha256Hex } from "./report.ts";

export const BOT = 900;
export const MAINTAINER = 7;
export const OWNER = 41;
export const STRANGER = 42;

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

export interface Made {
  readonly entry: CommunityEntry;
  readonly folder: string;
}

export interface Options {
  readonly id?: string;
  readonly kind?: Kind;
  readonly entryJson?: Record<string, unknown>;
  readonly files?: Record<string, string>;
  /** The report's own members over the right ones; `null` leaves the report out. */
  readonly report?: Record<string, unknown> | null;
  readonly versions?: number[];
}

/** An entry whose versions each carry a report that is right for them, unless `report` says otherwise. */
export function entryOf(options: Options = {}): CommunityEntry {
  const id = options.id ?? "friend";
  const kind = options.kind ?? "soul";
  const entry = text(JSON.stringify({ id, kind, title: "A friend", ...options.entryJson }));
  const files = new Map(Object.entries(options.files ?? { "body.txt": "Be kind." }).map(([name, body]) => [name, text(body)] as const));
  const versions: CommunityVersion[] = (options.versions ?? [1]).map((version) => {
    const covered: Record<string, string> = { ".entry/entry.json": sha256Hex(entry) };
    for (const [name, bytes] of files) {
      covered[name] = sha256Hex(bytes);
    }
    const report =
      options.report === null
        ? undefined
        : text(
            JSON.stringify({
              v: 1,
              kind,
              entry: id,
              version,
              passed: true,
              checkedAt: "2026-11-21",
              head: "a".repeat(40),
              sensitive: false,
              files: covered,
              ...options.report,
            }),
          );
    return { version, files, report };
  });
  return { kind, id, entry, entryFiles: new Map(), owners: undefined, versions };
}

export const folderOf = (kind: Kind, id: string, version: number): string => `community/${kind}s/${id}/v${version}`;
export const shaOf = (label: string): string => sha256Hex(text(label)).slice(0, 40);

export interface World {
  readonly forge: Forge;
  readonly history: History;
  readonly pulls: Map<string, Pull[]>;
  readonly pushed: Map<string, { id: number; login: string }>;
  readonly introduced: Map<string, string>;
  /** Commits after an introduction that changed a path (the bot's report files left out), by path. */
  readonly changed: Map<string, string[]>;
  readonly withdrawalCommits: string[];
  readonly withdrawnAt: Map<string, string>;
  /** The path and the ignore list of every `changedAfter` call. */
  readonly asked: { path: string; ignore: readonly string[] }[];
}

export function world(): World {
  const pulls = new Map<string, Pull[]>();
  const pushed = new Map<string, { id: number; login: string }>();
  const introduced = new Map<string, string>();
  const changed = new Map<string, string[]>();
  const withdrawalCommits: string[] = [];
  const withdrawnAt = new Map<string, string>();
  const asked: World["asked"] = [];
  return {
    asked,
    pulls,
    pushed,
    introduced,
    changed,
    withdrawalCommits,
    withdrawnAt,
    forge: { pullsOf: async (sha) => pulls.get(sha) ?? [], commitAuthor: async (sha) => pushed.get(sha) },
    history: {
      introducedBy: (path) => introduced.get(path),
      firstVersionBy(entryPath) {
        const numbered = [...introduced]
          .filter(([path]) => path.startsWith(`${entryPath}/v`))
          .map(([path, sha]) => [Number(path.slice(entryPath.length + 2)), sha] as const);
        return numbered.sort((a, b) => a[0] - b[0])[0]?.[1];
      },
      changedAfter(_sha, path, ignore) {
        asked.push({ path, ignore });
        return changed.get(path) ?? [];
      },
      withdrawalCommits: () => withdrawalCommits,
      withdrawnAt: (sha) => (withdrawnAt.has(sha) ? text(withdrawnAt.get(sha) as string) : undefined),
    },
  };
}

/** A version merged by `mergedBy` as a pull request by `author`, whose head is the one the report audited unless `head` says otherwise. */
export function merged(
  w: World,
  entry: CommunityEntry,
  version: number,
  who: { author?: number; mergedBy?: number; head?: string; login?: string } = {},
): string {
  const sha = shaOf(`${entry.id} v${version}`);
  w.introduced.set(folderOf(entry.kind, entry.id, version), sha);
  w.pulls.set(sha, [
    {
      number: version,
      merged: true,
      mergeCommit: sha,
      mergedById: who.mergedBy ?? BOT,
      authorId: who.author ?? OWNER,
      authorLogin: who.login ?? "octocat",
      headSha: who.head ?? "a".repeat(40),
    },
  ]);
  return sha;
}
