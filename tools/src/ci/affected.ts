import { existsSync } from "node:fs";
import { join } from "node:path";
import { extraTests } from "../prepush-guards.ts";
import { listTestFiles } from "./balance.ts";
import { runVitest, type VitestRun, vitestArgs } from "./tests.ts";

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
  readonly why: string;
}

/**
 * The test files a lane's pull request into dev runs in a part's projects: those Vitest relates to the change (`--changed` follows imports, across workspace
 * packages), the cross-cutting guard set prepush also runs (tools/src/prepush-guards.ts), and every test of the repository's checks. Undefined when the
 * relation can't be read: the caller then runs the whole projects, never fewer tests on a guess. The batch into main and the nightly never come here.
 */
export function affectedFiles(projects: readonly string[], base: string, io: AffectedIo): AffectedFiles | undefined {
  const own = projects.filter((project) => project !== WHOLE_PROJECT);
  const related = own.length === 0 ? [] : io.related(own, base);
  if (related === undefined) {
    return undefined;
  }
  const whole = projects.includes(WHOLE_PROJECT) ? io.all([WHOLE_PROJECT]) : [];
  const guards = extraTests(io.changed(base), false, io.exists).filter((path) => own.some((project) => path.startsWith(`${project}/`)));
  const files = [...new Set([...related, ...guards, ...whole])].sort();
  return {
    files,
    why: `${related.length} related test files, ${guards.filter((guard) => !related.includes(guard)).length} more guard tests and ${whole.length} of the repository's checks`,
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

/** The real executions: Vitest's `list --changed`, the checkout's files and git. A listing that fails says why through `say`, the job's log by default. */
export function affectedIo(
  root: string,
  git: (args: string[]) => string,
  say: (text: string) => void = (text) => process.stderr.write(`${text}\n`),
): AffectedIo {
  return {
    related: (projects, base) => {
      const listed = runVitest(root, ["list", "--filesOnly", "--changed", base, ...vitestArgs({ projects }).slice(1)], { capture: true });
      const failure = listingFailure(listed);
      if (failure !== undefined) {
        say(failure);
        return undefined;
      }
      return listed.stdout.split("\n").filter((line) => line.trim() !== "");
    },
    all: (projects) => listTestFiles(root, projects),
    changed: (base) =>
      git(["diff", "--name-only", base, "HEAD"])
        .split("\n")
        .filter((line) => line !== ""),
    exists: (path) => existsSync(join(root, path)),
  };
}
