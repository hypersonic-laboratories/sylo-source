import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { type Git, runGit } from "../deploy/changes.ts";
import { workspaceLines } from "./inputs.ts";

/**
 * What `tsc -b` writes for the root tsconfig.json's projects, as the cache takes it (a `*` is one folder or name, never more): each project's build info,
 * beside its tsconfig or, for crypto/wasm, in its outDir's parent, and the outDir of each project that emits. The WebAssembly module beside crypto/wasm's
 * output (crypto/wasm/dist/wasm) has a cache of its own and stays out. A test holds this list to what TypeScript says each project writes.
 */
export const SEED_PATHS: readonly string[] = [
  ".railway/*.tsbuildinfo",
  "apps/*/*.tsbuildinfo",
  "apps/api/dist",
  "apps/hub/dist",
  "crypto/*/*.tsbuildinfo",
  "crypto/wasm/dist/*.tsbuildinfo",
  "crypto/wasm/dist/ts",
  "packages/*/*.tsbuildinfo",
  "packages/*/dist",
  "tools/*.tsbuildinfo",
  "tools/dist",
  "tools/chat/*.tsbuildinfo",
  "tools/chat/dist",
];

/** Whether a SEED_PATHS entry names `path`, from the repository's root: its `*` stands for any part of one name, never a `/`. */
export function seedPathMatches(pattern: string, path: string): boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${source}$`).test(path);
}

/** Every seed's key starts so; the hash of what makes a seed unusable and the hour it was saved in follow. */
export const SEED_PREFIX = "sylo-typecheck-seed-";

/** Ends the multi-line `paths` output; no path holds it. */
const PATHS_END = "SYLO_TYPECHECK_SEED_PATHS";

/** What decides whether a seed is of use to a checkout: the compiler, the projects' configuration and the Node it runs on. */
export interface SeedInputs {
  /** Every tsconfig*.json the checkout tracks, by path from the repository's root, with its text. */
  readonly tsconfigs: ReadonlyMap<string, string>;
  /** pnpm-workspace.yaml, whose catalogue pins the compiler. */
  readonly workspace: string;
  /** .nvmrc. */
  readonly node: string;
}

/** A seed's cache key, and the prefixes a job restores the newest seed by: any hour's (a lane's pull request) or this day's (dev-gate.yml's own). */
export interface Seed {
  readonly key: string;
  readonly prefix: string;
  readonly dayPrefix: string;
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * The seed's key for these inputs at `now`: `sylo-typecheck-seed-<sha256>-<UTC date and hour>`, so dev saves at most one seed an hour (a save under a key
 * that exists is skipped) and a job restores the newest one by its prefix. The hash takes the catalogue's lines about TypeScript, .nvmrc and each tsconfig's
 * path and text; tsc -b compares every other file by content and rechecks what differs.
 */
export function seedKey(inputs: SeedInputs, now: Date): Seed {
  const typescript = workspaceLines(inputs.workspace, new Set(["typescript"])).map((line) => line.trim());
  if (typescript.length === 0) {
    throw new Error("pnpm-workspace.yaml pins no typescript, so the seed's key can't hold the compiler's version");
  }
  if (!inputs.tsconfigs.has("tsconfig.json")) {
    throw new Error("the checkout tracks no tsconfig.json at its root, which is what tsc -b builds");
  }
  const tsconfigs = [...inputs.tsconfigs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, text]) => [path, sha256(text)]);
  const hash = sha256(JSON.stringify({ typescript, node: inputs.node.trim(), tsconfigs }));
  const hour = now.toISOString().slice(0, "YYYY-MM-DDTHH".length);
  const prefix = `${SEED_PREFIX}${hash}-`;
  return { key: `${prefix}${hour}`, prefix, dayPrefix: `${prefix}${hour.slice(0, "YYYY-MM-DDT".length)}` };
}

/** The lines for $GITHUB_OUTPUT: `key`, `prefix`, `day-prefix`, and `paths`, SEED_PATHS one per line, as the cache actions take them. */
export function seedOutput(seed: Seed): string {
  return [`key=${seed.key}`, `prefix=${seed.prefix}`, `day-prefix=${seed.dayPrefix}`, `paths<<${PATHS_END}`, ...SEED_PATHS, PATHS_END].join("\n");
}

/** A SEED_PATHS entry's paths in a tree, one `*` segment at a time, by `list` (the names in a folder from the root, none when it doesn't exist). */
export function expandSeedPath(pattern: string, list: (dir: string) => readonly string[]): string[] {
  let found = [""];
  for (const segment of pattern.split("/")) {
    found = found.flatMap((dir) =>
      (segment.includes("*") ? list(dir).filter((name) => seedPathMatches(segment, name)) : [segment]).map((name) => (dir === "" ? name : `${dir}/${name}`)),
    );
  }
  return found;
}

/** Where ageSeed sets a restored seed's build info: long before any checkout, and not the zero time TypeScript reads as a missing file. */
export const SEED_AGE = new Date("2000-01-01T00:00:00.000Z");

/**
 * Sets every build info file of a restored seed at `root` to SEED_AGE and gives back their paths. tsc -b compares a project's files with its build info by
 * content only when they are newer than it: a seed saved while this job installed, or on a host whose clock runs ahead, is newer than this checkout, and
 * tsc -b would pass the projects it predates unread.
 */
export function ageSeed(root: string): string[] {
  // A `*` before the last segment matches files too (crypto/Cargo.lock): a path that isn't a folder holds nothing.
  const list = (dir: string): string[] => {
    try {
      return readdirSync(join(root, dir));
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) {
        return [];
      }
      throw error;
    }
  };
  const files = SEED_PATHS.filter((pattern) => pattern.endsWith(".tsbuildinfo"))
    .flatMap((pattern) => expandSeedPath(pattern, list))
    .filter((path) => statSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true);
  for (const path of files) {
    utimesSync(join(root, path), SEED_AGE, SEED_AGE);
  }
  return files;
}

/** The seed's inputs in the checkout at `root`: the tsconfig*.json files git tracks there, at any depth, the workspace and .nvmrc. */
export function readSeedInputs(root: string, git: Git = runGit): SeedInputs {
  const read = (path: string): string => readFileSync(join(root, path), "utf8");
  const tracked = git(["-C", root, "ls-files", "-z", "--", ":(glob)**/tsconfig*.json"])
    .split("\0")
    .filter((path) => path !== "");
  return { tsconfigs: new Map(tracked.map((path) => [path, read(path)])), workspace: read("pnpm-workspace.yaml"), node: read(".nvmrc") };
}
