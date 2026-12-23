import { existsSync } from "node:fs";
import { join } from "node:path";
import { extraTests, pinsSource } from "../prepush-guards.ts";
import { relatedTests, testFolders } from "../prepush-related.ts";
import { inThisRun, listTestFiles, loads, vitestListing } from "./balance.ts";
import { testFilesOf, type VitestRun } from "./tests.ts";

/**
 * The project whose tests read workflows, configs and other packages' files rather than import them (tests.ts, ALWAYS): no import graph says which of its
 * tests a change breaks, so an affected run still runs all of it.
 */
export const WHOLE_PROJECT = "tools";

/** The executions an affected run needs, injected so the selection is testable without Vitest. */
export interface AffectedIo {
  /** Test files of these projects that changed since `base` or import a file that did, or undefined when Vitest could not say. */
  readonly related: (projects: readonly string[], base: string) => string[] | undefined;
  /** Every test file of these projects. */
  readonly all: (projects: readonly string[]) => string[];
  /** Paths changed since `base`. */
  readonly changed: (base: string) => string[];
  readonly exists: (path: string) => boolean;
}

export interface AffectedFiles {
  readonly files: string[];
  /** Selected test files the projects' configs leave out of this run. */
  readonly leftOut: string[];
  readonly why: string;
}

/**
 * The test files a lane's pull request into dev runs in a part's projects: those Vitest relates to the change (`--changed` follows imports, across workspace
 * packages), the guards prepush also runs (tools/src/prepush-guards.ts: a cross-cutting set, and the tests that read or start what they don't import), and
 * every test of the repository's checks. Undefined when the relation can't be read: the caller then runs the whole projects, never fewer tests on a guess. The
 * batch into main and the nightly never come here.
 */
export function affectedFiles(projects: readonly string[], base: string, io: AffectedIo): AffectedFiles | undefined {
  const own = projects.filter((project) => project !== WHOLE_PROJECT);
  const related = own.length === 0 ? [] : io.related(own, base);
  if (related === undefined) {
    return undefined;
  }
  const whole = projects.includes(WHOLE_PROJECT) ? io.all([WHOLE_PROJECT]) : [];
  const listed = own.length === 0 ? [] : io.all(own);
  const named = extraTests(io.changed(base), false, io.exists).filter((path) => own.some((project) => path.startsWith(`${project}/`)));
  const more = [...new Set([...named, ...listed.filter(pinsSource)])].filter((path) => !related.includes(path));
  // Vitest's own lists hold only what this run can run; some guards are named by hand, so they are held to such a list too.
  const guards = inThisRun(more, listed, io.exists);
  const files = [...new Set([...related, ...guards.files, ...whole])].sort();
  const left = guards.leftOut.length === 0 ? "" : `; left out of this run by the projects' configs: ${guards.leftOut.join(", ")}`;
  return {
    files,
    leftOut: guards.leftOut,
    why: `${related.length} related test files, ${guards.files.length} more guard tests and ${whole.length} of the repository's checks${left}`,
  };
}

/** How many of the listing's last lines of stderr a failure shows. */
export const FAILURE_TAIL = 40;

/**
 * Why Vitest's listing of the related tests gave no answer, for the job's log: how it ended (its status, the signal that killed it, the error that kept it
 * from starting or stopped it) and the end of what it wrote to stderr. Undefined when it answered.
 */
export function listingFailure(listed: VitestRun): string | undefined {
  if (listed.status === 0) {
    return undefined;
  }
  const ended = [
    listed.status === null ? "no exit status" : `exit status ${listed.status}`,
    ...(listed.signal === undefined || listed.signal === null ? [] : [`signal ${listed.signal}`]),
    ...(listed.error === undefined ? [] : [`error ${(listed.error as NodeJS.ErrnoException).code ?? listed.error.name}: ${listed.error.message}`]),
  ].join(", ");
  const lines = listed.stderr.split(/\r?\n/).filter((line) => line.trim() !== "");
  const tail = lines.slice(-FAILURE_TAIL);
  const shown = tail.length === 0 ? "It wrote nothing to stderr." : `The last ${tail.length} of ${lines.length} lines it wrote to stderr:\n${tail.join("\n")}`;
  return `vitest list --changed gave no list of related tests (${ended}). ${shown}`;
}

/**
 * The real executions: Vitest's `list --changed`, the checkout's files and git. A listing that fails says why through `say`, the job's log by default, and is
 * tried once more: every job of a sharded run needs the same answer.
 */
export function affectedIo(
  root: string,
  git: (args: string[]) => string,
  say: (text: string) => void = (text) => process.stderr.write(`${text}\n`),
  list: typeof vitestListing = vitestListing,
): AffectedIo {
  return {
    related: (projects, base) => {
      try {
        // Vitest takes a base git can't read for a change of no files, and lists none with status 0.
        git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
      } catch {
        say(`git can't read ${base}, the commit the change is compared with, so vitest list --changed would name no test`);
        return undefined;
      }
      for (let attempt = 1; attempt <= 2; attempt++) {
        const { run, files } = list(root, projects, { changedSince: base });
        const failure = listingFailure(run);
        if (failure === undefined) {
          return files;
        }
        say(`attempt ${attempt} of 2: ${failure}`);
      }
      return undefined;
    },
    all: (projects) => listTestFiles(root, projects),
    changed: (base) =>
      git(["diff", "--name-only", base, "HEAD"])
        .split("\n")
        .filter((line) => line !== ""),
    exists: (path) => existsSync(join(root, path)),
  };
}

/** The app's project, whose own import aliases the text graph does not follow: its tests all count. */
const UNGRAPHED = "apps/app";

/**
 * About how many seconds of tests an affected run holds, by the timings table: what decides its number of jobs (partRuns), in a job with no install, so from
 * the import graph read as text and not from Vitest. It counts high: a project the graph can't answer for counts whole. Which tests run is never decided here.
 */
export function affectedSeconds(root: string, projects: readonly string[], changed: readonly string[], seconds: Readonly<Record<string, number>>): number {
  const graphed = projects.filter((project) => project !== WHOLE_PROJECT && project !== UNGRAPHED);
  const reached =
    graphed.length === 0
      ? []
      : relatedTests(
          root,
          changed.filter((path) => existsSync(join(root, path))),
          testFolders(graphed),
        );
  const whole = projects.filter((project) => reached === undefined || !graphed.includes(project));
  const files = new Set([...(reached ?? []), ...testFilesOf(whole, Object.keys(seconds))]);
  return loads([[...files]], seconds)[0] ?? 0;
}
