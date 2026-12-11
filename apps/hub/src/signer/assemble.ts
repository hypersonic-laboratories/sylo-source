// The Hub both `main`s make: the first-party content and the community versions the publish check let through, built by the pinned build (build.ts). A community entry that the build
// refuses, or that shares an id with a first-party one, is left out and named, so one author's mistake never stops the Hub being signed; a problem in the first-party content does.

import { type BuildInput, type Built, build, sha256 } from "../build.ts";
import type { CommunityMeta, Source } from "../content.ts";
import type { CommunityEntry } from "./community.ts";
import type { Accepted, Withdrawal } from "./publish.ts";

export const COMMUNITY_REPOSITORY = "https://github.com/hypersonic-laboratories/sylo-hub-source";

export interface Assembly {
  readonly built: Built;
  /** The community entries the build refused, each with its first problem, content-free. */
  readonly left: readonly { readonly entry: string; readonly why: string }[];
  readonly community: readonly string[];
}

const folderOf = { soul: "souls", skill: "skills", app: "apps" } as const;

/** The primary files of every version, the ones a withdrawal names by hash: the zip of a pod app and the body of a skill or soul. By entry id and version. */
export function primariesOf(entries: readonly CommunityEntry[]): Map<string, Map<number, string[]>> {
  const out = new Map<string, Map<number, string[]>>();
  for (const entry of entries) {
    const versions = new Map<number, string[]>();
    for (const version of entry.versions) {
      versions.set(
        version.version,
        [...version.files].filter(([name]) => /\.sylo$|^body\.(?:md|txt)$/u.test(name)).map(([, bytes]) => sha256(bytes)),
      );
    }
    out.set(entry.id, versions);
  }
  return out;
}

/** A community version as the build reads an entry: its `entry.json`, the files beside it and the files of the version, with what the signer knows of the merge. */
export function toSource(accepted: Accepted): Source | string {
  const { entry, version, report } = accepted;
  let authored: unknown;
  try {
    authored = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(entry.entry));
  } catch {
    return "entry.json is not JSON";
  }
  const files = new Map<string, Uint8Array>(entry.entryFiles);
  for (const [name, bytes] of version.files) {
    if (files.has(name)) {
      return `${name} is in the entry's folder and in the version's`;
    }
    files.set(name, bytes);
  }
  const folder = `community/${folderOf[entry.kind]}/${entry.id}/v${version.version}`;
  const meta: CommunityMeta = {
    version: version.version,
    author: accepted.author,
    review: accepted.review,
    reviewed: report.checkedAt,
    report: `${COMMUNITY_REPOSITORY}/blob/main/${folder}/report.md`,
    source: `${COMMUNITY_REPOSITORY}/tree/main/${folder}`,
  };
  return { community: meta, folder: folderOf[entry.kind], name: entry.id, authored, entry: entry.entry, files };
}

/** The `withdrawn.json` items of the verified community withdrawals: the hash of what the version's primary files are, so a reader that holds the zip or the body stops it. */
export function withdrawnItems(
  withdrawals: readonly Withdrawal[],
  versions: ReadonlyMap<string, ReadonlyMap<number, string[]>>,
): { hash: string; entry: string; why: string }[] {
  return withdrawals.flatMap((each) => (versions.get(each.entry)?.get(each.version) ?? []).map((hash) => ({ hash, entry: each.entry, why: each.why })));
}

export interface AssembleInput {
  readonly first: Omit<BuildInput, "sources" | "withdrawn"> & { readonly sources: readonly Source[]; readonly withdrawn: unknown };
  readonly accepted: readonly Accepted[];
  readonly withdrawals: readonly Withdrawal[];
  /** Every version's primary hashes by entry, for the withdrawals (also of versions no longer a candidate). */
  readonly primaries: ReadonlyMap<string, ReadonlyMap<number, string[]>>;
}

/** Builds both `main`s. Each community entry the build names in a problem is dropped and the build is made again, up to as many times as there are community entries. */
export function assemble(input: AssembleInput): Assembly | { readonly problems: readonly string[] } {
  const left: { entry: string; why: string }[] = [];
  const firstParty = new Set(input.first.sources.map((each) => each.name));
  let community: { id: string; source: Source }[] = [];
  for (const each of input.accepted) {
    const source = toSource(each);
    if (typeof source === "string") {
      left.push({ entry: each.entry.id, why: source });
    } else if (firstParty.has(each.entry.id)) {
      left.push({ entry: each.entry.id, why: "its id is a first-party entry's" });
    } else {
      community.push({ id: each.entry.id, source });
    }
  }
  const ours = Array.isArray(input.first.withdrawn) ? input.first.withdrawn : [];
  const theirs = withdrawnItems(input.withdrawals, input.primaries);
  const withdrawn = [...ours, ...theirs.filter((item) => !ours.some((each: { hash?: unknown }) => each.hash === item.hash))];
  // A version that carries bytes a withdrawal names is a fixed file the build refuses, which would stop everything: it is left out.
  const gone = new Set(theirs.map((each) => each.hash));
  community = community.filter((each) => {
    const same = [...each.source.files.values()].some((bytes) => gone.has(sha256(bytes)));
    if (same) {
      left.push({ entry: each.id, why: "it holds a file that a withdrawal names" });
    }
    return !same;
  });
  for (let round = 0; round <= community.length + 1; round++) {
    const outcome = build({ ...input.first, sources: [...input.first.sources, ...community.map((each) => each.source)], withdrawn });
    if (outcome.ok) {
      return { built: outcome, left, community: community.map((each) => each.id) };
    }
    const named = (each: { id: string; source: Source }) => (problem: string) =>
      problem.startsWith(`${each.source.folder}/${each.id}:`) || problem.startsWith(`${each.id}:`);
    const blamed = community.filter((each) => outcome.problems.some(named(each)));
    if (blamed.length === 0) {
      return { problems: outcome.problems };
    }
    for (const each of blamed) {
      left.push({ entry: each.id, why: outcome.problems.find(named(each))?.slice(0, 200) ?? "the build refuses it" });
    }
    community = community.filter((each) => !blamed.includes(each));
  }
  return { problems: ["the build still refuses community entries after dropping each one named"] };
}
