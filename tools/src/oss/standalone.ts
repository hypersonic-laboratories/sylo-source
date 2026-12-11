import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PROJECTS } from "../ci/tests.ts";
import { moduleProblem } from "../crypto-module.ts";
import { blockers, type CopyPlan, checkTarget, planCopy, report, trackedFiles, writeCopy } from "./copy-out.ts";
import { copyGitEnv, uncommitted } from "./source-git.ts";

// pnpm oss:standalone                   the public copy as someone holding only it would take it: written to a fresh temporary folder with one commit
//                                       of its own, installed with no network, typechecked, linted and tested there (its repository checks, the tools
//                                       project, and the backend's); the folder is removed when every step passed, and kept, its path printed, when one failed
// pnpm oss:standalone --tests all       every test project the copy holds, not only those two
// pnpm oss:standalone --keep <folder>   the copy goes to that empty folder outside this repository instead, and stays there
// Refused from a tree with uncommitted changes, and while anything blocks a copy (pnpm oss --dry-run lists it). CI runs it nightly.

export const USAGE = "usage: pnpm oss:standalone [--tests tools|all] [--keep <empty folder outside this repository>]";

export type Tests = "tools" | "all";

export interface Options {
  readonly tests: Tests;
  readonly keep: string | undefined;
}

/** The options, or the usage line for anything else: an unknown flag, a flag twice, a missing or empty value, a word on its own. */
export function parseOptions(argv: readonly string[]): Options | string {
  let values: { tests?: string[]; keep?: string[] };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: { tests: { type: "string", multiple: true }, keep: { type: "string", multiple: true } },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    return USAGE;
  }
  const [tests = "tools", ...moreTests] = values.tests ?? [];
  const [keep, ...moreKeeps] = values.keep ?? [];
  if (moreTests.length > 0 || moreKeeps.length > 0 || keep === "" || (tests !== "tools" && tests !== "all")) {
    return USAGE;
  }
  return { tests, keep };
}

/** The run's steps in order, as it numbers them. */
export const STEPS: readonly string[] = [
  "the plan",
  "the copy, with one commit of its own",
  "the offline install",
  "the typecheck and Biome",
  "the tests",
  "the folder",
];

/** A command run in the copy through pnpm: its arguments, and whether it gets the typecheck's heap. */
export interface CopyCommand {
  readonly args: readonly string[];
  readonly heap: boolean;
}

// No network: the store this machine's install filled (the job's own, in CI) holds every package the copy's lockfile names, or pnpm fails naming one.
export const INSTALL: CopyCommand = { args: ["install", "--frozen-lockfile", "--offline"], heap: false };

// What the repository's own `pnpm typecheck` and `pnpm lint` run (package.json), which standalone-run.test.ts holds equal. The copy lint and the
// prompt measure judge text the copy holds unchanged, which the gate judges on the same commit; deps:check needs the network.
export const BUILD: readonly CopyCommand[] = [
  { args: ["exec", "tsc", "-b"], heap: true },
  { args: ["exec", "tsc", "-p", "apps/extension"], heap: true },
  { args: ["exec", "biome", "ci", "--error-on-warnings", "."], heap: false },
];

// The backend is the one project the copy holds only in part (it leaves the commercial edition out), so its tests there prove what the repository's can't.
export const TESTED: readonly string[] = ["tools", "apps/api"];

/** The tests: the projects in `dirs` by the names the test selection gives them, or every project the copy's Vitest config lists. */
export function testCommand(tests: Tests, dirs: readonly string[] = TESTED): CopyCommand {
  const projects = dirs.flatMap((dir) => {
    const project = PROJECTS[dir];
    if (project === undefined) {
      throw new Error(`${dir} is no Vitest project`);
    }
    return ["--project", project];
  });
  return { args: tests === "all" ? ["exec", "vitest", "run"] : ["exec", "vitest", "run", ...projects], heap: false };
}

// tsc -b holds every project's program in one process, which outgrew 4 GiB; the gate's typecheck step gives it this, and so does the copy's.
export const TYPECHECK_HEAP = "--max-old-space-size=8192";

export function withHeap(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, NODE_OPTIONS: TYPECHECK_HEAP };
}

// The only names a command in the copy takes from this run's environment, compared without case (Windows writes `Path`), each with what needs it.
// Nothing else reaches the copy: no token, no address with a password in it, nothing of CI's (GITHUB_, ACTIONS_, RUNNER_), no NODE_OPTIONS but the heap.
export const PASSED: Readonly<Record<string, string>> = {
  PATH: "where node, git, pnpm and the build scripts' programs are found",
  TMPDIR: "the temporary folder on Unix, under which the tests make theirs",
  TEMP: "the temporary folder on Windows",
  TMP: "the temporary folder on Windows, read where TEMP isn't",
  LOCALAPPDATA: "programs installed for this Windows user: the Python install manager's python3 downloads a runtime into an empty one",
  CI: "how pnpm and Vitest behave on a CI runner, as in the gate",
  VITEST_MAX_WORKERS: "how many test workers this machine allows",
};

/** The run's own folders a command in the copy is given: an empty home, and the package store and metadata cache this checkout's install filled. */
export interface CopyPlaces {
  readonly home: string;
  readonly store: string;
  readonly cache: string;
}

/**
 * What every command in the copy sees: the names PASSED from `from`, a home of the run's own, so no file of this machine's home (an `.npmrc`, git's
 * config) is read, and pnpm's store and cache by name, which pnpm would otherwise look for under that empty home.
 */
export function childEnv(from: NodeJS.ProcessEnv, places: CopyPlaces, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const passed = Object.entries(from).filter(([name]) => Object.hasOwn(PASSED, name.toUpperCase()));
  const home = platform === "win32" ? { HOME: places.home, USERPROFILE: places.home, APPDATA: join(places.home, "AppData", "Roaming") } : { HOME: places.home };
  return { ...Object.fromEntries(passed), ...home, pnpm_config_store_dir: places.store, pnpm_config_cache_dir: places.cache };
}

/** The run's empty home, with the folder Windows tools read their per-user settings from. */
export function makeHome(home: string): void {
  mkdirSync(join(home, "AppData", "Roaming"), { recursive: true });
}

/** Where this checkout's pnpm keeps its store or its metadata cache, as the caller's own settings say; undefined when pnpm can't say. */
export function pnpmPlace(repoRoot: string, pnpm: readonly string[], what: "store" | "cache"): string | undefined {
  const [program = "pnpm", ...script] = pnpm;
  const run = spawnSync(program, [...script, what, "path"], { cwd: repoRoot, encoding: "utf8" });
  const place = run.status === 0 ? run.stdout.trim().split("\n").at(-1)?.trim() : undefined;
  return place === "" ? undefined : place;
}

// The copy's tests list its files with `git ls-files` and grep them with `git grep`, and Biome reads its ignore file through git: one commit, every
// file written in it (`--force`: one an ignore rule matches too, as this repository tracks it), by an author named here, with no hook and no signing.
export const COMMIT: readonly (readonly string[])[] = [
  ["init", "--quiet", "--initial-branch=main"],
  ["add", "--all", "--force"],
  [
    "-c",
    "user.name=copy-out",
    "-c",
    "user.email=copy-out@example.invalid",
    "commit",
    "--quiet",
    "--no-verify",
    "--no-gpg-sign",
    "--message",
    "The public copy",
  ],
];

/**
 * How the copy's commands start pnpm: the pnpm that started this run (`npm_execpath`), its script under this Node or its standalone program; else
 * the `pnpm` on the PATH, but not on Windows, where that is a .cmd shim, which no process starts without a shell. Undefined where there is none.
 */
export function pnpmStart(platform: NodeJS.Platform, execpath: string | undefined, node: string): readonly string[] | undefined {
  if (execpath !== undefined) {
    const name = execpath.split(/[\\/]/).at(-1) ?? "";
    if (/^pnpm\.[cm]?js$/.test(name)) {
      return [node, execpath];
    }
    if (/^pnpm(?:\.exe)?$/.test(name)) {
      return [execpath];
    }
  }
  return platform === "win32" ? undefined : ["pnpm"];
}

export const NO_PNPM = "run it through pnpm (pnpm oss:standalone): on Windows the pnpm on the PATH is a .cmd shim, which no process starts without a shell";
export const NO_PLACES = "pnpm store path and pnpm cache path must answer here: the copy installs from this checkout's store and metadata cache";

/** Why the run can't start, all said at once and before anything is written, so one try names every fix. */
export function refusals(found: {
  readonly changes: readonly string[];
  readonly keep: string | undefined;
  readonly module: string | undefined;
  readonly pnpm: boolean;
  readonly places: boolean;
}): string[] {
  return [
    ...(found.changes.length > 0 ? [`commit or drop these first, so the copy is what was reviewed:\n${found.changes.join("\n")}`] : []),
    ...(found.keep === undefined ? [] : [`--keep: ${found.keep}`]),
    ...(found.module === undefined ? [] : [found.module]),
    ...(found.pnpm ? [] : [NO_PNPM]),
    ...(found.pnpm && !found.places ? [NO_PLACES] : []),
  ];
}

/** Where the install rewrote the lockfile it was given, by its first line that differs; undefined when it left every byte. */
export function lockfileChange(written: Uint8Array, after: Uint8Array): string | undefined {
  const [before, now] = [Buffer.from(written), Buffer.from(after)];
  if (before.equals(now)) {
    return undefined;
  }
  let at = 0;
  while (at < before.length && at < now.length && before[at] === now[at]) {
    at += 1;
  }
  const line = before.subarray(0, at).toString("latin1").split("\n").length;
  return `the install rewrote the copy's pnpm-lock.yaml from line ${line}: the pruned lockfile isn't the one pnpm keeps for the copy's manifests (prune.ts)`;
}

/** A step's failure as the run's last line; in CI also an error annotation, since the job's `continue-on-error` leaves the run green. */
export function failureLines(message: string, ci: boolean): string[] {
  const [first = ""] = message.split("\n");
  return ci ? [message, `::error title=The public copy::${first}`] : [message];
}

class StepFailure extends Error {
  override readonly name = "StepFailure";
}

const shown = (args: readonly string[]): string => args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(" ");

function problemOf(what: string, run: SpawnSyncReturns<unknown>): string | undefined {
  if (run.error !== undefined) {
    return `${what} didn't start (${run.error.message})`;
  }
  return run.status === 0 ? undefined : `${what} failed (${run.status === null ? `signal ${run.signal}` : `exit ${run.status}`})`;
}

/** How the copy's commands run: pnpm's start, and the environment every command there is given (childEnv). */
export interface CopyRun {
  readonly pnpm: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

/** One command of the copy through pnpm, its output streamed; throws naming it when it fails. */
function inCopy(dir: string, run: CopyRun, command: CopyCommand): void {
  const [program = "pnpm", ...script] = run.pnpm;
  console.log(`  pnpm ${shown(command.args)}`);
  const env = command.heap ? withHeap(run.env) : run.env;
  const problem = problemOf(
    `pnpm ${shown(command.args)}`,
    spawnSync(program, [...script, ...command.args], { cwd: dir, env, stdio: ["ignore", "inherit", "inherit"] }),
  );
  if (problem !== undefined) {
    throw new StepFailure(problem);
  }
}

function gitInCopy(dir: string, env: NodeJS.ProcessEnv, args: readonly string[]): string {
  const run = spawnSync("git", args, { cwd: dir, env: copyGitEnv(env), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const problem = problemOf(`git ${shown(args)}`, run);
  if (problem !== undefined) {
    throw new StepFailure(`${problem}: ${run.stderr?.trim() ?? ""}`);
  }
  return run.stdout;
}

/** The copy written, as committed in it, with its lockfile's bytes as written, which the install must leave as they are. */
export interface WrittenCopy {
  readonly dir: string;
  readonly files: number;
  readonly lockfile: Uint8Array;
}

export function writeWithCommit(repoRoot: string, plan: CopyPlan, dir: string, env: NodeJS.ProcessEnv): WrittenCopy {
  mkdirSync(dir, { recursive: true });
  writeCopy(repoRoot, plan, dir);
  const lockfile = readFileSync(join(dir, "pnpm-lock.yaml"));
  for (const args of COMMIT) {
    gitInCopy(dir, env, args);
  }
  const files = plan.copied.length + plan.added.size;
  const committed = gitInCopy(dir, env, ["ls-files", "-z"])
    .split("\0")
    .filter((path) => path !== "").length;
  if (committed !== files) {
    throw new StepFailure(`the copy's commit holds ${committed} files, not the ${files} written`);
  }
  return { dir, files, lockfile };
}

const NO_NETWORK = [
  "pnpm's output above names what it lacked.",
  "The install never falls back to the network: the store this machine's install filled must hold every package the copy's lockfile names",
].join(" ");

export function installOffline(copy: WrittenCopy, run: CopyRun): void {
  try {
    inCopy(copy.dir, run, INSTALL);
  } catch (error) {
    throw new StepFailure(`${error instanceof Error ? error.message : String(error)}; ${NO_NETWORK}`, { cause: error });
  }
  const changed = lockfileChange(copy.lockfile, readFileSync(join(copy.dir, "pnpm-lock.yaml")));
  if (changed !== undefined) {
    throw new StepFailure(changed);
  }
}

export function typecheckAndLint(dir: string, run: CopyRun): void {
  for (const command of BUILD) {
    inCopy(dir, run, command);
  }
}

/** Where the build leaves the crypto core's WebAssembly module, which the tests load; the copy's crypto/ sources are this checkout's. */
export const MODULE_DIR = "crypto/wasm/dist/wasm";

export function moduleAndTests(repoRoot: string, dir: string, run: CopyRun, tests: Tests): void {
  cpSync(join(repoRoot, MODULE_DIR), join(dir, MODULE_DIR), { recursive: true });
  console.log(`  the crypto module copied from this checkout's ${MODULE_DIR}`);
  inCopy(dir, run, testCommand(tests));
}

const seconds = (since: number): string => `${((performance.now() - since) / 1000).toFixed(1)} s`;

function step<T>(at: number, detail: string, work: () => T): T {
  const label = `[${at}/${STEPS.length}] ${STEPS[at - 1] ?? ""}`;
  console.log(`oss:standalone ${label}${detail === "" ? "" : `: ${detail}`}`);
  const start = performance.now();
  try {
    const result = work();
    console.log(`oss:standalone ${label}: ok (${seconds(start)})`);
    return result;
  } catch (error) {
    throw new StepFailure(`oss:standalone ${label}: failed after ${seconds(start)}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

/** The plan, printed as the dry run prints it, or a failure naming what blocks a copy. */
export function plannedCopy(repoRoot: string): CopyPlan {
  const plan = planCopy(repoRoot, trackedFiles(repoRoot), new Date().getUTCFullYear());
  for (const line of report(plan)) {
    console.log(line);
  }
  const blocking = blockers(plan);
  if (blocking.length > 0) {
    throw new StepFailure(blocking.map((line) => `a copy would be refused: ${line}`).join("\n"));
  }
  return plan;
}

/** What the run needs before it writes anything, or its exit code: 2 for a wrong option, 1 for a refusal. */
function ready(
  argv: readonly string[],
  repoRoot: string,
): { options: Options; keep: string | undefined; pnpm: readonly string[]; store: string; cache: string } | number {
  const options = parseOptions(argv);
  if (typeof options === "string") {
    console.error(options);
    return 2;
  }
  const keep = options.keep === undefined ? undefined : resolve(options.keep);
  const pnpm = pnpmStart(process.platform, process.env.npm_execpath, process.execPath);
  const store = pnpm === undefined ? undefined : pnpmPlace(repoRoot, pnpm, "store");
  const cache = pnpm === undefined ? undefined : pnpmPlace(repoRoot, pnpm, "cache");
  const refused = refusals({
    changes: uncommitted(repoRoot),
    keep: keep === undefined ? undefined : checkTarget(repoRoot, keep),
    module: moduleProblem(),
    pnpm: pnpm !== undefined,
    places: store !== undefined && cache !== undefined,
  });
  for (const line of refused) {
    console.error(`oss:standalone refused: ${line}`);
  }
  return refused.length > 0 || pnpm === undefined || store === undefined || cache === undefined ? 1 : { options, keep, pnpm, store, cache };
}

export function main(argv: readonly string[], repoRoot: string): number {
  const start = ready(argv, repoRoot);
  if (typeof start === "number") {
    return start;
  }
  const { options, keep, pnpm, store, cache } = start;
  let dir: string | undefined;
  try {
    const plan = step(1, "what goes, pruned, and what the scrubber finds in it", () => plannedCopy(repoRoot));
    // The run's folder holds its empty home and, unless --keep names another, the copy; it goes when every step passed.
    const work = mkdtempSync(join(tmpdir(), "sylo-copy-"));
    const home = join(work, "home");
    makeHome(home);
    const run: CopyRun = { pnpm, env: childEnv(process.env, { home, store, cache }) };
    const into = keep ?? join(work, "copy");
    dir = into;
    const copy = step(2, into, () => writeWithCommit(repoRoot, plan, into, run.env));
    step(3, `pnpm ${shown(INSTALL.args)}, then the lockfile byte for byte`, () => installOffline(copy, run));
    step(4, "the repository's own typecheck and lint", () => typecheckAndLint(into, run));
    step(5, options.tests === "all" ? "every project" : "the tools project and the backend's", () => moduleAndTests(repoRoot, into, run, options.tests));
    step(6, keep === undefined ? `removed (${work})` : `kept at ${into}`, () => rmSync(work, { recursive: true, force: true, maxRetries: 3 }));
  } catch (error) {
    for (const line of failureLines(error instanceof Error ? error.message : String(error), process.env.GITHUB_ACTIONS === "true")) {
      console.error(line);
    }
    if (dir !== undefined) {
      console.error(`oss:standalone: the copy is kept at ${dir}`);
    }
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), fileURLToPath(new URL("../../../", import.meta.url)));
}
