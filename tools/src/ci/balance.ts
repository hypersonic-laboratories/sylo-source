import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, relative, sep } from "node:path";
import { PROJECTS, runVitest, type VitestRun, vitestArgs } from "./tests.ts";

/** Where the measured durations of the balanced parts' test files are checked in, from the repository's root. */
export const TIMINGS_PATH = "tools/ci/timings.json";

/** Seconds of test time by repository-relative test file, for each balanced part (PARTS in tests.ts) by name. */
export type Timings = Readonly<Partial<Record<string, Readonly<Record<string, number>>>>>;

/** The table, read strictly: a part's name and file keys, and finite positive seconds. */
export function parseTimings(json: string): Timings {
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${TIMINGS_PATH} needs an object of parts`);
  }
  for (const [part, files] of Object.entries(parsed)) {
    if (typeof files !== "object" || files === null || Array.isArray(files)) {
      throw new Error(`${TIMINGS_PATH}: ${part} needs an object of files`);
    }
    for (const [file, seconds] of Object.entries(files)) {
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
        throw new Error(`${TIMINGS_PATH}: ${part} ${file} needs seconds above zero`);
      }
    }
  }
  return parsed as Timings;
}

export function readTimings(root: string): Timings {
  return parseTimings(readFileSync(join(root, TIMINGS_PATH), "utf8"));
}

/** One line per file, so a refresh is a readable diff. */
export function formatTimings(timings: Timings): string {
  const parts = Object.keys(timings)
    .sort()
    .map((part) => {
      const lines = Object.entries(timings[part] ?? {})
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([file, seconds]) => `    ${JSON.stringify(file)}: ${seconds}`);
      return `  ${JSON.stringify(part)}: {\n${lines.join(",\n")}\n  }`;
    });
  return `{\n${parts.join(",\n")}\n}\n`;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 1;
};

/**
 * Splits `files` into `count` shards by their measured seconds, the longest first onto the lightest shard, so no shard is more than one file
 * heavier than the lightest. A file the table lacks (added since it was measured) weighs the table's median. The same files and table always
 * give the same shards, which is how each of a part's jobs finds its own without talking to the others. `firstHolds` is what the first shard's job does
 * besides tests, in the table's seconds, so it takes that much less of them.
 */
export function balance(files: readonly string[], seconds: Readonly<Record<string, number>>, count: number, firstHolds = 0): string[][] {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`${count} isn't a number of shards`);
  }
  const fallback = median(Object.values(seconds));
  const weight = (file: string): number => seconds[file] ?? fallback;
  const ordered = [...new Set(files)].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1));
  const shards: string[][] = Array.from({ length: count }, () => []);
  const load = Array.from({ length: count }, (_, at) => (at === 0 ? firstHolds : 0));
  for (const file of ordered) {
    let lightest = 0;
    for (let at = 1; at < count; at++) {
      if ((load[at] ?? 0) < (load[lightest] ?? 0)) {
        lightest = at;
      }
    }
    shards[lightest]?.push(file);
    load[lightest] = (load[lightest] ?? 0) + weight(file);
  }
  return shards.map((shard) => shard.sort());
}

/** The estimated seconds of each shard `balance` makes, for the docs and the tests. */
export function loads(shards: readonly (readonly string[])[], seconds: Readonly<Record<string, number>>): number[] {
  const fallback = median(Object.values(seconds));
  return shards.map((shard) => shard.reduce((sum, file) => sum + (seconds[file] ?? fallback), 0));
}

/** `<index>/<count>` as Vitest's `--shard` writes it. */
export function parseShard(shard: string): { readonly index: number; readonly count: number } {
  const [, index, count] = shard.match(/^([1-9]\d*)\/([1-9]\d*)$/) ?? [];
  if (index === undefined || count === undefined || Number(index) > Number(count)) {
    throw new Error(`${shard} isn't a shard (<index>/<count>)`);
  }
  return { index: Number(index), count: Number(count) };
}

/**
 * The files of one shard. Vitest takes a file as a substring of its path, so a listed file that is part of another's path would run in two
 * shards; that throws instead of running a test twice or in none.
 */
export function shardFiles(files: readonly string[], seconds: Readonly<Record<string, number>>, shard: string, firstHolds = 0): string[] {
  const { index, count } = parseShard(shard);
  const unique = [...new Set(files)];
  for (const file of unique) {
    const inside = unique.find((other) => other !== file && other.includes(file));
    if (inside !== undefined) {
      throw new Error(`${file} is part of ${inside}'s path, so a filter on it would run both`);
    }
  }
  return balance(unique, seconds, count, firstHolds)[index - 1] ?? [];
}

/** The test files Vitest would run for these projects, from the repository's root, in sorted order. */
export function listTestFiles(root: string, projects: readonly string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const { run, files } = vitestListing(root, projects, { env });
  if (run.status !== 0) {
    throw new Error(`vitest list exited with ${run.status}: ${run.stderr.slice(-500)}`);
  }
  return files;
}

/** What `vitest list` named, and how it ended: `files` is empty when it failed. */
export interface Listing {
  readonly run: VitestRun;
  readonly files: string[];
}

/**
 * Vitest's own list of these projects' test files, from the repository's root, sorted, each once: all of them, or those that changed since `changedSince` or
 * import a file that did. Read from its JSON report, never its printed lines: those are `[project] path`, which as a file filter matches nothing. A project's
 * config may leave files out by `env`, so it is the environment the tests run with.
 */
export function vitestListing(
  root: string,
  projects: readonly string[],
  options: { readonly env?: NodeJS.ProcessEnv; readonly changedSince?: string } = {},
): Listing {
  const dir = mkdtempSync(join(tmpdir(), "vitest-list-"));
  try {
    const report = join(dir, "files.json");
    const changed = options.changedSince === undefined ? [] : ["--changed", options.changedSince];
    const run = runVitest(root, ["list", "--filesOnly", `--json=${report}`, ...changed, ...vitestArgs({ projects }).slice(1)], {
      capture: true,
      env: options.env ?? process.env,
    });
    return { run, files: run.status === 0 ? listedFiles(readFileSync(report, "utf8"), root) : [] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function listedFiles(json: string, root: string): string[] {
  const entries: unknown = JSON.parse(json);
  if (!Array.isArray(entries)) {
    throw new Error("vitest list wrote no list");
  }
  const files = entries.map((entry: unknown) => {
    const file = (entry as { file?: unknown }).file;
    if (typeof file !== "string") {
      throw new Error("vitest list wrote an entry with no file");
    }
    return relative(root, file).split(sep).join("/");
  });
  return [...new Set(files)].sort();
}

/** A selection split by what Vitest runs here: `leftOut` is the test files on disk that the projects' own configs leave out of this run. */
export interface InThisRun {
  readonly files: string[];
  readonly leftOut: string[];
}

/**
 * Keeps the selected files Vitest lists for this run. A path that names no file throws: it is a garbled selection, not a test left out, and as a filter it
 * would match nothing and leave the run green.
 */
export function inThisRun(selected: readonly string[], listed: readonly string[], exists: (path: string) => boolean): InThisRun {
  const runnable = new Set(listed);
  const leftOut = selected.filter((file) => !runnable.has(file));
  const garbled = leftOut.filter((file) => !exists(file));
  if (garbled.length > 0) {
    throw new Error(`the selection names what is no test file: ${garbled.slice(0, 5).join(", ")}`);
  }
  return { files: selected.filter((file) => runnable.has(file)), leftOut };
}

/** The test files a Vitest JSON report holds, whatever came of them, from the repository's root; none when it isn't a report. */
export function filesRun(report: unknown, root: string): Set<string> {
  const results: unknown = (report as { testResults?: unknown } | undefined | null)?.testResults;
  const names = (Array.isArray(results) ? results : []).map((result: { name?: unknown } | null) => result?.name);
  return new Set(names.filter((name) => typeof name === "string").map((name) => relative(root, name).split(sep).join("/")));
}

/** Which of the files a run was given its report lacks: Vitest ignores a filter that matches nothing, so a run can pass without one. */
export function notRun(files: readonly string[], report: unknown, root: string): string[] {
  const ran = filesRun(report, root);
  return files.filter((file) => !ran.has(file));
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
// `✓  edge (workerd)  src/x.test.ts (12 tests) 1.2s` (the default reporter's line for a file, which a failing one starts with ❯).
const FILE_LINE = /^(?:\S+\s+)?[✓❯]\s+(\S.*?)\s{2}(\S+)\s+\(\d+ tests?[^)]*\)\s*(\d+(?:\.\d+)?)(ms|s)\s*$/;

/**
 * Seconds of test time by repository-relative file, from the default reporter's log of one or more runs of a part (the largest of a file's
 * lines when several show it). The reporter names a file from its project's folder.
 */
export function timingsFromLogs(logs: readonly string[]): Record<string, number> {
  const dirs = new Map(Object.entries(PROJECTS).map(([dir, name]) => [name, dir]));
  const found: Record<string, number> = {};
  for (const log of logs) {
    for (const line of log.replace(ANSI, "").split("\n")) {
      const [, project, path, amount, unit] = line.trimEnd().match(FILE_LINE) ?? [];
      const dir = project === undefined ? undefined : dirs.get(project);
      if (dir === undefined || path === undefined || amount === undefined) {
        continue;
      }
      const raw = unit === "ms" ? Number(amount) / 1000 : Number(amount);
      const seconds = Math.max(0.01, Math.round(raw * 100) / 100);
      const file = posix.normalize(posix.join(dir, path));
      found[file] = Math.max(found[file] ?? 0, seconds);
    }
  }
  return found;
}

/** Replaces one part's section of the table in the checkout at `root` with what the logs measured. */
export function updateTimings(root: string, part: string, logs: readonly string[]): number {
  const measured = timingsFromLogs(logs);
  const count = Object.keys(measured).length;
  if (count === 0) {
    throw new Error("the logs hold no test file's line");
  }
  writeFileSync(join(root, TIMINGS_PATH), formatTimings({ ...readTimings(root), [part]: measured }));
  return count;
}
