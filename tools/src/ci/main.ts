import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Git, runGit } from "../deploy/changes.ts";
import { listRunJobs, listSuccessfulRuns } from "../deploy/deploys.ts";
import { gitHubApi } from "../deploy/github.ts";
import { affectedFiles, affectedIo, affectedSeconds } from "./affected.ts";
import { listTestFiles, readTimings, shardFiles, TIMINGS_PATH, updateTimings } from "./balance.ts";
import { biomeTargets, checkWithBiome, fileIn, spawnBiome } from "./biome-changed.ts";
import {
  benchChanged,
  boxPinsChanged,
  browserChanged,
  desktopChanged,
  desktopLintChanged,
  desktopSystems,
  moduleKey,
  rustChanged,
  selfhostImageChanged,
} from "./changes.ts";
import { devRed, gateBase, lastGreen as lastDevGreen } from "./dev-red.ts";
import { attribute, failedIds, lastPassedTip, parseObservations, reportDevTests, testedRange } from "./dev-tests.ts";
import { flakyScan, type RetryIo, retryIo, runRetrying } from "./flaky.ts";
import type { Decision } from "./inputs.ts";
import { knownRedFor, readKnownRed } from "./known-red.ts";
import { certified, certifiedForProduction, GATE_WORKFLOW, lastGreen } from "./last-green.ts";
import { checkLedger } from "./ledger.ts";
import { mainRed, mainRevert } from "./main-red.ts";
import { checkMigrations } from "./migrations.ts";
import { type PassGit, passOutput, pipelinePass } from "./pipeline-pass.ts";
import { parseQuarantineRun, quarantineRuns, readFlaky, requiredArgs, runQuarantine } from "./quarantine.ts";
import { lastTriedImage } from "./selfhost-image.ts";
import {
  changedPaths,
  checksProblems,
  everything,
  frontendPerformanceIn,
  type NeedResult,
  narrowLockfile,
  PARTS,
  type PartRun,
  parsePartRun,
  parsePartRuns,
  partRuns,
  readWorkspace,
  runVitest,
  type Selection,
  type ShardChoice,
  selectTests,
  vitestArgs,
} from "./tests.ts";
import { ageSeed, readSeedInputs, SEED_AGE, seedKey, seedOutput } from "./typecheck-seed.ts";

export const HELP = `Usage:
  node tools/src/ci/main.ts migrations-appended <base> <head>
  node tools/src/ci/main.ts rust-changed <before> <after>
  node tools/src/ci/main.ts desktop-changed <before> <after>
  node tools/src/ci/main.ts desktop-lint-changed <before> <after>
  node tools/src/ci/main.ts browser-changed <before> <after>
  node tools/src/ci/main.ts bench-changed <before> <after>
  node tools/src/ci/main.ts box-pins-changed <before> <after>
  node tools/src/ci/main.ts selfhost-image-changed <before> <after>
  GH_TOKEN=<token> GITHUB_REPOSITORY=<owner/name> TIP=<sha> node tools/src/ci/main.ts selfhost-image-base
  node tools/src/ci/main.ts biome-changed <before> <after>
  node tools/src/ci/main.ts module-key <commit>
  node tools/src/ci/main.ts typecheck-seed
  node tools/src/ci/main.ts typecheck-seed-age
  FRONTEND_PERFORMANCE=<true|false> TEST_PARTS=<json> node tools/src/ci/main.ts frontend-performance-in
  GH_TOKEN=<token> GITHUB_REPOSITORY=<owner/name> node tools/src/ci/main.ts last-green <head>
  GH_TOKEN=<token> GITHUB_REPOSITORY=<owner/name> node tools/src/ci/main.ts certified <commit> [--production]
  node tools/src/ci/main.ts test-parts <before> <after>
  node tools/src/ci/main.ts test-parts all
  PART=<json> node tools/src/ci/main.ts test-part
  node tools/src/ci/main.ts pipeline-pass <branch> <head>
  QUARANTINE=<json> node tools/src/ci/main.ts quarantine-run
  GH_TOKEN=<token> GITHUB_REPOSITORY=<owner/name> node tools/src/ci/main.ts flaky-scan [--since <YYYY-MM-DD>] [--write]
  node tools/src/ci/main.ts timings-update <part> <log>...
  GH_TOKEN=<token> node tools/src/ci/main.ts main-red
  GH_TOKEN=<token> TIP=<sha> BEFORE=<sha> node tools/src/ci/main.ts dev-gate-base
  GH_TOKEN=<token> TIP=<sha> BEFORE=<sha> FAILED=<jobs> RUN_URL=<url> node tools/src/ci/main.ts dev-red
  GH_TOKEN=<token> node tools/src/ci/main.ts main-revert [--branch <name>] [--dry-run] [--no-dispatch]
  NEEDS=<json> node tools/src/ci/main.ts checks-passed

rust-changed  prints rust=true when the commits after <before> up to <after> change what gate.yml's rust job checks (crypto/, its scripts,
              the vector files, or, through the lockfile, the workspace config or the allowlist, what the module's tests run with and the
              crates' gates), and rust=false when they don't; true when there's no <before> to compare with. Says why on stderr.
desktop-changed
              prints desktop=true when those commits change what the desktop app is built from (apps/desktop/, the scripts that gate and
              build it, the files its tests read, or the crates' allowlist or release age), and desktop=false when they don't; true as
              above. Then desktop-systems=<json>: the systems to build on, all three when the app's workspace, the script that builds it,
              its workflow or the crates changed (or as above), else Linux alone. Says why on stderr.
desktop-lint-changed
              prints desktop-lint=true when those commits change what the desktop lint (rust.sh desktop lint, a step of gate.yml's checks job on a
              pull request into dev) checks: the app's workspace, the crypto core's crates it links, the script, or the crates' allowlist or
              release age; and desktop-lint=false when they don't; true as above. Says why on stderr.
browser-changed
              prints browser=true when those commits change what gate.yml's browser job builds and runs (apps/browser/, its workflow and
              Node), and browser=false when they don't; true as above. Says why on stderr.
bench-changed prints bench=true when those commits change what gate.yml's bench job builds and checks (the bench's container image, the
              runner, the terminal client and the packages they import), and bench=false when they don't; true as above. Says why on stderr.
box-pins-changed
              prints box-pins=true when those commits change what \`pnpm deps:check:box\` reads (the browser box's Dockerfile, which pins its programs,
              the check, or the release age), and box-pins=false when they don't; true as above. Says why on stderr.
selfhost-image-changed
              prints selfhost-image=true when those commits change what selfhost-image.yml's test build builds and tries (the server image's
              packages, what its Dockerfile copies, the installs' inputs and the copy-out), and selfhost-image=false when they don't; true as above.
selfhost-image-base
              prints base=<sha>: the commit the newest successful run of selfhost-image.yml tried (its run's name says it), when it is TIP
              or an ancestor of it; empty when none is or GitHub can't be read. Reads GH_TOKEN, GITHUB_REPOSITORY and TIP. Says why on stderr.
biome-changed runs Biome (biome ci --error-on-warnings) on the files those commits changed that exist here and are of a kind Biome reads, as
              gate.yml's Biome step does for a lane's pull request into dev, and exits as Biome did; nothing runs when none is. The whole repository
              (package.json's lint) when one changes how Biome judges other files (biome-changed.ts) or there's no <before>. Says what it checks on stderr.
module-key    prints module-key=<key>: the cache key of the WebAssembly module built from <commit>, a full commit id.
typecheck-seed
              prints, for this checkout, the cache key of the typecheck's seed (what tsc -b wrote on a tip of dev, typecheck-seed.ts) as key=, the
              prefixes the newest seed is restored by as prefix= (any hour) and day-prefix= (this UTC day), and the paths the cache holds as paths.
typecheck-seed-age
              sets the build info files of a restored seed to 2000-01-01, so tsc -b compares every project's files with it by content (typecheck-seed.ts).
frontend-performance-in
              prints frontend-performance-in=job, tests or none: where gate.yml runs the frontend performance cases, from whether the change needs
              them (FRONTEND_PERFORMANCE) and the test jobs (TEST_PARTS, the test-parts= output): in the tests job's affected entry when there is one.
last-green    prints sha=<commit>: the commit of main's newest full run (gate.yml's schedule or workflow_dispatch) whose checks job passed on a
              trusted pool (\`sylo-main\` or the fast \`sylo-pr\` one), an ancestor of <head> (or <head> itself); sha= when there's none or
              GitHub can't be read. A pull request's run and a run on any other pool never count. Reads GH_TOKEN and GITHUB_REPOSITORY. Says why
              on stderr.
certified     exits 0 when a full run of main passed at exactly <commit> (the same test as last-green), a commit of origin/main in this
              clone, and 1 saying why when none did. With --production, which a production deploy takes as proof the commit was tested
              whole, it also exits 0 when gate.yml's run for a push to the production branch passed at exactly <commit>, a commit of
              origin/production in this clone (a hotfix merged straight into that branch).
test-parts    prints test-parts=<json>: gate.yml's test jobs, for the Vitest projects the commits after <before> up to <after> touch and those
              depending on them (tools/src/ci/tests.ts); with all, for every project. Says why on stderr. With <before>, it
              first fails when <after> rewrites a line of the client protocol's ledger of landed minors that <before> holds (ledger.ts).
              Also prints quarantine=<json>: the job that runs the quarantined tests (tools/ci/flaky.json) of those projects, or [].
test-part     runs one of those jobs' tests, given as PART, and exits as Vitest did. The quarantined tests of its projects are left out. A
              balanced part's shard runs the files tools/ci/timings.json balances into it. It fails when Vitest's report lacks a file it was given.
              When it fails on named tests alone (at most 20), it runs those once more; when they pass, the part passes and each is recorded as a "flaky test" annotation (flaky.ts).
pipeline-pass prints pass=sync or pass=revert when the pull request into dev from <branch> (a sync/ or revert/ branch) with head commit <head> is exactly
              git's own merge of main into dev (every commit neither origin/dev nor origin/main holds is a merge of two parents with the tree git
              writes for them), or git's own revert, on one of the last 50 commits of origin/dev's first-parent chain, of a single-parent commit among
              those 50 that is that commit or older (pipeline-pass.ts); gate.yml then runs no tests for it. pass= for anything else, a failed git command
              included. <head> is a full commit id. Says why on stderr.
flaky-scan    reads the "flaky test" annotations of the last 2 days of ci runs (or --since) and prints the tools/ci/flaky.json entries it
              proposes; with --write it adds them to the file in this checkout. A maintainer's job commits that as a pull request.
timings-update
              replaces <part>'s section of tools/ci/timings.json with the per-file seconds in the default reporter's logs of its jobs.
quarantine-run
              runs the quarantined tests given as QUARANTINE (the quarantine= output's entry), and once more if they fail, logging each attempt.
main-red      opens, updates or closes the one "main is red" issue from the latest decisive run of main's ci (main-red.ts). Reads GH_TOKEN
              and GITHUB_REPOSITORY.
dev-gate-base prints base=<sha>: where dev-gate.yml's checks start, the commit of the newest green run of dev-gate.yml on an ancestor of TIP, so the
              commits of a run a newer push replaced while it waited, and of a red run, are checked by the run that finishes; BEFORE, or TIP's parent, when
              no green run is known or GitHub can't be read. Reads GH_TOKEN, GITHUB_REPOSITORY, TIP and BEFORE. Says why on stderr.
dev-red       after a run of dev-gate.yml: opens or updates the one "dev is red" issue naming the first red commit when FAILED (comma-separated job names)
              is not empty, opens a revert pull request into dev when that commit is the clear breaker, and closes the issue when FAILED is empty.
              Reads GH_TOKEN, GITHUB_REPOSITORY, GITHUB_SERVER_URL, TIP, BEFORE, FAILED and RUN_URL.
dev-tests-base
              prints base=<sha>: the commit of the newest passed run of dev-tests.yml that is an ancestor of TIP (the tests since it are selected), empty when none is.
              Reads GH_TOKEN, GITHUB_REPOSITORY and TIP.
dev-tests-failures
              prints the ids the failed test jobs of run RUN_ID named, one per line, less tools/ci/known-red.json's. Reads GH_TOKEN, GITHUB_REPOSITORY and RUN_ID.
dev-tests-report
              after tools/ci/attribute.sh: comments on the pull request of each commit that broke tests, once. Reads GH_TOKEN, GITHUB_REPOSITORY, RUN_ID, RUN_URL,
              BASE (may be empty), TIP and OBSERVATIONS (the text attribute.sh wrote).
main-revert   when main (or --branch) has been red 10 minutes or more and no fix is green, opens a pull request that reverts the first commit of
              the red streak, on a branch revert/<short sha>, labelled auto-revert, and starts ci on that branch (--no-dispatch leaves ci alone).
              --dry-run decides and says what it would do, changing nothing. Reads GH_TOKEN, GITHUB_REPOSITORY, GITHUB_SERVER_URL.
migrations-appended
              exits 1 naming each problem when apps/edge/wrangler.jsonc at <head> repeats a migration tag or does not keep <base>'s tags as a prefix.
checks-passed exits 0 when every job gate.yml's checks job needs passed, given as NEEDS (\${{ toJSON(needs) }}), and 1 saying which didn't.`;

export class UsageError extends Error {
  override readonly name = "UsageError";
}

export type CiCommand =
  | { readonly kind: "help" }
  | {
      readonly kind:
        | "rust-changed"
        | "desktop-changed"
        | "desktop-lint-changed"
        | "browser-changed"
        | "bench-changed"
        | "box-pins-changed"
        | "selfhost-image-changed"
        | "biome-changed";
      readonly before: string;
      readonly after: string;
    }
  | { readonly kind: "module-key"; readonly commit: string }
  | { readonly kind: "last-green"; readonly head: string }
  | { readonly kind: "migrations-appended"; readonly base: string; readonly head: string }
  | { readonly kind: "certified"; readonly commit: string; readonly production: boolean }
  | { readonly kind: "test-parts"; readonly before: string; readonly after: string }
  | { readonly kind: "test-parts-all" }
  | { readonly kind: "pipeline-pass"; readonly branch: string; readonly head: string }
  | {
      readonly kind:
        | "test-part"
        | "checks-passed"
        | "quarantine-run"
        | "main-red"
        | "dev-red"
        | "dev-gate-base"
        | "dev-tests-base"
        | "selfhost-image-base"
        | "dev-tests-failures"
        | "dev-tests-report"
        | "typecheck-seed"
        | "typecheck-seed-age"
        | "frontend-performance-in";
    }
  | { readonly kind: "main-revert"; readonly branch: string; readonly dryRun: boolean; readonly dispatch: boolean }
  | { readonly kind: "flaky-scan"; readonly since: string | undefined; readonly write: boolean }
  | { readonly kind: "timings-update"; readonly part: string; readonly logs: readonly string[] };

export function parseCiArgs(argv: readonly string[]): CiCommand {
  const [verb, ...rest] = argv;
  if (verb === undefined || verb === "--help" || verb === "-h") {
    return { kind: "help" };
  }
  const single = parseOneCommit(verb, rest);
  if (single !== undefined) {
    return single;
  }
  if (
    verb === "test-part" ||
    verb === "checks-passed" ||
    verb === "quarantine-run" ||
    verb === "main-red" ||
    verb === "dev-red" ||
    verb === "dev-gate-base" ||
    verb === "dev-tests-base" ||
    verb === "selfhost-image-base" ||
    verb === "dev-tests-failures" ||
    verb === "dev-tests-report" ||
    verb === "typecheck-seed" ||
    verb === "typecheck-seed-age" ||
    verb === "frontend-performance-in"
  ) {
    if (rest.length > 0) {
      throw new UsageError(`${verb} takes no arguments`);
    }
    return { kind: verb };
  }
  if (verb === "main-revert") {
    return parseRevertArgs(rest);
  }
  if (verb === "flaky-scan" || verb === "timings-update") {
    return maintenanceArgs(verb, rest);
  }
  if (verb === "test-parts" && rest.length === 1 && rest[0] === "all") {
    return { kind: "test-parts-all" };
  }
  if (
    verb !== "rust-changed" &&
    verb !== "desktop-changed" &&
    verb !== "desktop-lint-changed" &&
    verb !== "browser-changed" &&
    verb !== "bench-changed" &&
    verb !== "box-pins-changed" &&
    verb !== "selfhost-image-changed" &&
    verb !== "biome-changed" &&
    verb !== "test-parts"
  ) {
    throw new UsageError(`unknown command ${verb}`);
  }
  return { kind: verb, ...commits(verb, rest) };
}

/** The commands that take commit ids: module-key, last-green, certified, migrations-appended and pipeline-pass. */
function parseOneCommit(verb: string, rest: readonly string[]): CiCommand | undefined {
  if (verb === "pipeline-pass") {
    const [branch, head, ...extra] = rest;
    if (branch === undefined || head === undefined || extra.length > 0) {
      throw new UsageError("pipeline-pass takes <branch> and <head>");
    }
    return { kind: verb, branch, head };
  }
  if (verb === "module-key") {
    return { kind: verb, commit: oneCommit(verb, "commit", rest) };
  }
  if (verb === "certified") {
    const production = rest.at(-1) === "--production";
    return { kind: verb, commit: oneCommit(verb, "commit", production ? rest.slice(0, -1) : rest), production };
  }
  if (verb === "migrations-appended") {
    const [base, head, ...extra] = rest;
    if (base === undefined || head === undefined || extra.length > 0 || base.startsWith("-") || head.startsWith("-")) {
      throw new UsageError("migrations-appended takes <base> and <head>");
    }
    return { kind: verb, base, head };
  }
  return verb === "last-green" ? { kind: verb, head: oneCommit(verb, "head", rest) } : undefined;
}

const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

function parseRevertArgs(rest: readonly string[]): CiCommand {
  let branch = "main";
  let dryRun = false;
  let dispatch = true;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--no-dispatch") {
      dispatch = false;
    } else if (arg === "--branch") {
      index += 1;
      branch = rest[index] ?? "";
      if (!BRANCH_NAME.test(branch) || branch.includes("..")) {
        throw new UsageError("--branch takes a branch name");
      }
    } else {
      throw new UsageError(`main-revert does not take ${String(arg)}`);
    }
  }
  return { kind: "main-revert", branch, dryRun, dispatch };
}

function maintenanceArgs(verb: "flaky-scan" | "timings-update", rest: readonly string[]): CiCommand {
  if (verb === "timings-update") {
    const [part, ...logs] = rest;
    if (part === undefined || logs.length === 0) {
      throw new UsageError("timings-update takes <part> and one or more logs");
    }
    return { kind: verb, part, logs };
  }
  return flakyScanArgs(rest);
}

function flakyScanArgs(rest: readonly string[]): CiCommand {
  let since: string | undefined;
  let write = false;
  for (let at = 0; at < rest.length; at++) {
    if (rest[at] === "--write") {
      write = true;
    } else if (rest[at] === "--since" && /^\d{4}-\d{2}-\d{2}$/.test(rest[at + 1] ?? "")) {
      since = rest[++at];
    } else {
      throw new UsageError("flaky-scan takes --since <YYYY-MM-DD> and --write");
    }
  }
  return { kind: "flaky-scan", since, write };
}

function oneCommit(verb: string, what: string, rest: readonly string[]): string {
  const [commit, ...extra] = rest;
  if (commit === undefined || extra.length > 0) {
    throw new UsageError(`${verb} takes <${what}>`);
  }
  return commit;
}

function commits(verb: string, rest: readonly string[]): { readonly before: string; readonly after: string } {
  const [before, after, ...extra] = rest;
  if (before === undefined || after === undefined || extra.length > 0) {
    throw new UsageError(`${verb} takes <before> and <after>`);
  }
  return { before, after };
}

/** `rust=`, `desktop=`, `desktop-lint=`, `browser=`, `bench=` or `selfhost-image=` for $GITHUB_OUTPUT. */
export function output(name: "rust" | "desktop" | "desktop-lint" | "browser" | "bench" | "selfhost-image" | "box-pins", decision: Decision): string {
  return `${name}=${decision.run}`;
}

/** Each `-changed` command's decision, and the output it sets. */
const CHANGED = {
  "rust-changed": { decide: rustChanged, output: "rust" },
  "desktop-changed": { decide: desktopChanged, output: "desktop" },
  "desktop-lint-changed": { decide: desktopLintChanged, output: "desktop-lint" },
  "browser-changed": { decide: browserChanged, output: "browser" },
  "bench-changed": { decide: benchChanged, output: "bench" },
  "box-pins-changed": { decide: boxPinsChanged, output: "box-pins" },
  "selfhost-image-changed": { decide: selfhostImageChanged, output: "selfhost-image" },
} as const;

/** `test-parts=` for $GITHUB_OUTPUT: the test matrix's entries, on one line. */
export function testPartsOutput(selection: Selection, choice?: ShardChoice): string {
  return `test-parts=${JSON.stringify(partRuns(selection.projects, choice))}`;
}

/** `quarantine=` for $GITHUB_OUTPUT: the quarantine job's matrix, the quarantined tests of the projects selected. */
export function quarantineOutput(selection: Selection, root: string): string {
  return `quarantine=${JSON.stringify(quarantineRuns(readFlaky(root), selection.projects))}`;
}

/**
 * Whether the run shards whatever it selects (`SHARD_ALWAYS=1`: the batch into main, the nightly), the files the timings table counts the selection by, and for
 * a lane's affected run (`AFFECTED_ONLY=1`) the seconds of the tests its change reaches.
 */
function shardChoice(root: string, { projects, changed }: Selected): ShardChoice {
  const seconds = readTimings(root)[PARTS[0]?.name ?? ""] ?? {};
  const affected = process.env.AFFECTED_ONLY === "1";
  return {
    timedFiles: Object.keys(seconds),
    always: process.env.SHARD_ALWAYS === "1",
    affected,
    ...(affected && changed !== undefined ? { affectedSeconds: affectedSeconds(root, projects, changed, seconds) } : {}),
  };
}

/** A selection with the paths it was made from, undefined when there was nothing to compare with. */
interface Selected extends Selection {
  readonly changed: readonly string[] | undefined;
}

function fromEnv(variable: string): string {
  const text = process.env[variable];
  if (text === undefined || text === "") {
    throw new UsageError(`${variable} isn't set`);
  }
  return text;
}

/** What test-parts selects: every project with `all` or nothing to compare with, else what the commits changed. */
function testSelection(command: Extract<CiCommand, { kind: "test-parts" | "test-parts-all" }>, root: string): Selected {
  if (command.kind === "test-parts-all") {
    return { ...everything("Every project runs."), changed: undefined };
  }
  const changed = changedPaths(command.before, command.after);
  return changed === undefined
    ? { ...everything(`There's no commit ${command.before} to compare with, so every project runs.`), changed }
    : { ...selectTests(narrowLockfile(changed, command.before, command.after, readWorkspace(root)), readWorkspace(root)), changed };
}

/**
 * A part's `vitest run`: its projects and shard, without the quarantined tests of those projects, which the quarantine job runs instead. A
 * balanced part's shard is `files` (balancedFiles) in place of Vitest's `--shard`.
 */
export function partArgs(root: string, run: PartRun, files?: readonly string[]): string[] {
  // A list that can't be read fails the part: it never runs more or fewer tests on a guess.
  const quarantined = requiredArgs(readFlaky(root), run.projects);
  return files === undefined ? vitestArgs(run, quarantined) : vitestArgs({ projects: run.projects }, [...files, ...quarantined]);
}

/** The part's name without its shard (`edge 3/8` is `edge`), which keys the timings table. */
export const partOf = (run: Pick<PartRun, "name">): string => run.name.replace(/ \d+\/\d+$/, "");

/** A balanced part's shard: the projects' test files, or an affected run's, split by their measured seconds the same way in every job of the part. */
export function balancedFiles(root: string, run: PartRun, listed: readonly string[] = listTestFiles(root, run.projects)): string[] {
  if (listed.length === 0 || run.shard === undefined) {
    throw new Error(`${run.name}: Vitest lists no test file for ${run.projects.join(", ")}`);
  }
  return shardFiles(listed, readTimings(root)[partOf(run)] ?? {}, run.shard, run.firstHolds ?? 0);
}

/** What a part's run reads and starts, injected so a test runs one over a small repository without writing to this job's log. */
export interface PartIo {
  readonly git: Git;
  readonly retry: RetryIo;
}

const partIo = (root: string): PartIo => ({ git: runGit, retry: retryIo((given, env) => runVitest(root, given, { env }).status ?? 1) });

export function runPart(root: string, run: PartRun, { git, retry }: PartIo = partIo(root)): number {
  const say = (text: string): void => retry.write(`${text}\n`);
  const affected = run.affected === true ? affectedFiles(run.projects, "HEAD^1", affectedIo(root, git, say)) : undefined;
  if (run.affected === true && affected === undefined && run.shard !== undefined) {
    // The other shards split the affected list: a share of the whole projects here would leave this shard's part of that list run by none of them.
    say(`${run.name}: the change could not be related to tests, so this shard can't tell which files are its own and the part fails`);
    return 1;
  }
  if (run.affected === true) {
    say(
      `${run.name}: ${affected === undefined ? "Vitest could not relate the change to tests, so every test of the projects runs" : `affected run: ${affected.why}`}`,
    );
  }
  if (affected?.files.length === 0) {
    // Every affected run holds the repository's checks, so a selection empty for any other reason than this run leaving its files out is a broken one.
    const nothing = affected.leftOut.length > 0;
    say(
      `${run.name}: ${nothing ? "nothing to test: every test file selected is left out of this run" : "the selection is empty and no file was left out of it, so the part fails"}`,
    );
    return nothing ? 0 : 1;
  }
  const files = run.balanced === true ? balancedFiles(root, run, affected?.files) : affected?.files;
  if (files?.length === 0) {
    say(`${run.name}: the balance gave this shard no file: the part has fewer files than shards, or the first shard has its static steps instead.`);
    return 0;
  }
  const args = partArgs(root, run, files);
  say(`${run.name}: vitest ${files === undefined ? args.join(" ") : `${args.filter((arg) => !files.includes(arg)).join(" ")} and ${files.length} files`}`);
  return runRetrying(
    run,
    root,
    args,
    retry,
    // A pull request's list is its base's (the merge commit's first parent), so the change can't excuse its own failure; a change that is the list alone is
    // judged by its own. A batch into main reads dev's tip (every change to it was a list-only pull request), so it is not checked for changing the list.
    process.env.KNOWN_RED_BATCH === "1" ? readKnownRed(root, process.env.KNOWN_RED_BASE) : knownRedFor(root, process.env.KNOWN_RED_BASE),
    files,
  );
}

/** Git for pipeline-pass: a failed command is an answer of none, never an error, so nothing passes on one. */
const quietGit: PassGit = (args) => {
  try {
    return runGit([...args]).trim();
  } catch {
    return undefined;
  }
};

/** `pass=` for $GITHUB_OUTPUT. Never fails the job: what can't be verified runs its tests. */
function pipelinePassed(branch: string, head: string): number {
  const ref = (name: string): string => quietGit(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}^{commit}`]) ?? "";
  const verdict = pipelinePass(quietGit, branch, { head, dev: ref("dev"), main: ref("main") });
  process.stderr.write(`pipeline-pass: ${verdict.pass === undefined ? "not verified, so the tests run" : `verified as a ${verdict.pass}, so no test runs`}: ${verdict.why}
`);
  process.stdout.write(`${passOutput(verdict)}
`);
  return 0;
}

function checksPassed(): number {
  const problems = checksProblems(JSON.parse(fromEnv("NEEDS")) as Record<string, NeedResult>);
  if (problems.length > 0) {
    process.stderr.write(`checks: these didn't pass:\n${problems.join("\n")}\n`);
    return 1;
  }
  process.stdout.write("checks: every part passed\n");
  return 0;
}

/** `frontend-performance-in=` for $GITHUB_OUTPUT, from the outputs of the changes job's frontend-performance and tests steps. */
function frontendPerformanceWhere(): number {
  const required = fromEnv("FRONTEND_PERFORMANCE");
  if (required !== "true" && required !== "false") {
    throw new Error(`FRONTEND_PERFORMANCE is ${required}, not true or false`);
  }
  const { where, why } = frontendPerformanceIn(required === "true", parsePartRuns(fromEnv("TEST_PARTS")));
  process.stderr.write(`${why}\n`);
  process.stdout.write(`frontend-performance-in=${where}\n`);
  return 0;
}

/** The commits after the last green full run up to the red one, as a line for the issue: the subjects, newest first; the checkout must hold the history. */
export function rangeLine(green: string, red: string, git = runGit): string {
  try {
    const subjects = git(["log", "--format=%h %s", `${green}..${red}`])
      .split("\n")
      .filter((line) => line !== "");
    const shown = subjects.slice(0, 40).map((line) => `  - ${line}`);
    const more = subjects.length > shown.length ? [`  - and ${subjects.length - shown.length} more`] : [];
    return [`Commits since the last green full run (\`${green.slice(0, 9)}\`), ${subjects.length} in all:`, ...shown, ...more].join("\n");
  } catch {
    return `The last green full run is \`${green.slice(0, 9)}\`; the range since it couldn't be listed here.`;
  }
}

async function runDevRed(): Promise<number> {
  const api = gitHubApi(process.env.GITHUB_REPOSITORY, process.env.GH_TOKEN, process.env.GITHUB_API_URL, fetch);
  const server = process.env.GITHUB_SERVER_URL ?? "https://github.com";
  const failed = (process.env.FAILED ?? "").split(",").filter((name) => name !== "");
  const input = { tip: fromEnv("TIP"), before: fromEnv("BEFORE"), failed, runUrl: fromEnv("RUN_URL"), remote: `${server}/${api.repository}.git` };
  process.stdout.write(`${await devRed(api, input)}\n`);
  return 0;
}

/** `base=` for $GITHUB_OUTPUT. Never fails the job: when GitHub can't be read, the push's own range is checked, as before a green run was known. */
async function runDevGateBase(): Promise<number> {
  const tip = fromEnv("TIP");
  const isCommit = (sha: string): boolean => {
    try {
      runGit(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  };
  let green: string | undefined;
  try {
    green = (await lastDevGreen(gitHubApi(process.env.GITHUB_REPOSITORY, process.env.GH_TOKEN, process.env.GITHUB_API_URL, fetch), tip))?.sha;
  } catch (error) {
    process.stderr.write(`dev-gate-base: the gate's runs couldn't be read (${(error as Error).message})\n`);
  }
  const base = gateBase(green, fromEnv("BEFORE"), runGit(["rev-parse", `${tip}^`]).trim(), isCommit);
  process.stderr.write(
    `dev-gate-base: ${green === undefined ? "no green run of the gate is known on an ancestor of the tip, so the push's own range" : "from the newest green run's commit"}: ${base}\n`,
  );
  process.stdout.write(`base=${base}\n`);
  return 0;
}

/** `base=` for $GITHUB_OUTPUT. Never fails the job: when GitHub can't be read, or no run is known, the base is empty and the image is built. */
async function runSelfhostImageBase(): Promise<number> {
  const tip = fromEnv("TIP");
  const isAncestor = (sha: string): boolean => {
    try {
      runGit(["merge-base", "--is-ancestor", sha, tip]);
      return true;
    } catch {
      return false;
    }
  };
  let base: string | undefined;
  try {
    base = await lastTriedImage(gitHubApi(process.env.GITHUB_REPOSITORY, process.env.GH_TOKEN, process.env.GITHUB_API_URL, fetch), tip, isAncestor);
  } catch (error) {
    process.stderr.write(`selfhost-image-base: the test build's runs couldn't be read (${(error as Error).message})\n`);
  }
  process.stderr.write(`selfhost-image-base: ${base === undefined ? "no successful run is known on the tip or an ancestor of it" : `from ${base}`}\n`);
  process.stdout.write(`base=${base ?? ""}\n`);
  return 0;
}

async function runDevTests(kind: "dev-tests-base" | "dev-tests-failures" | "dev-tests-report", root: string): Promise<number> {
  const api = gitHubApi(process.env.GITHUB_REPOSITORY, process.env.GH_TOKEN, process.env.GITHUB_API_URL, fetch);
  if (kind === "dev-tests-base") {
    const tip = fromEnv("TIP");
    const isAncestor = (sha: string): boolean => {
      try {
        runGit(["merge-base", "--is-ancestor", sha, tip]);
        return true;
      } catch {
        return false;
      }
    };
    process.stdout.write(`base=${(await lastPassedTip(api, tip, isAncestor)) ?? ""}\n`);
    return 0;
  }
  if (kind === "dev-tests-failures") {
    const ids = await failedIds(api, Number(fromEnv("RUN_ID")), readKnownRed(root, undefined));
    process.stdout.write(ids.map((id) => `${id}\n`).join(""));
    return 0;
  }
  // Everything but what attribute.sh saw is read afresh here: the ids from the run's annotations, the range from git at the tip.
  const range = testedRange(process.env.BASE ?? "", fromEnv("TIP"), (args) => runGit(["-C", root, ...args]));
  const chased = await failedIds(api, Number(fromEnv("RUN_ID")), readKnownRed(root, undefined));
  const attribution = attribute(chased, parseObservations(process.env.OBSERVATIONS ?? "", range));
  process.stdout.write(`${await reportDevTests(api, { runUrl: fromEnv("RUN_URL"), attribution, range })}\n`);
  return 0;
}

function migrationsAppended(base: string, head: string): number {
  const problems = checkMigrations(base, head);
  for (const problem of problems) {
    process.stderr.write(`${problem}\n`);
  }
  return problems.length === 0 ? 0 : 1;
}

/** `certified`: exits 0 when the commit was tested whole, by main's full run or, for production, by the production branch's own. */
async function certify(commit: string, production: boolean): Promise<number> {
  const api = gitHubApi(process.env.GITHUB_REPOSITORY, process.env.GH_TOKEN, process.env.GITHUB_API_URL, fetch);
  const sources = { runs: () => listSuccessfulRuns(api, GATE_WORKFLOW, "main"), jobsOf: (runId: number) => listRunJobs(api, runId), git: runGit };
  const { ok, log } = production
    ? await certifiedForProduction(commit, { jobsOf: sources.jobsOf, git: runGit, productionRuns: () => listSuccessfulRuns(api, GATE_WORKFLOW, "production") })
    : await certified(commit, sources);
  process.stderr.write(`${ok ? "" : "::error::"}${log}\n`);
  return ok ? 0 : 1;
}

async function main(argv: readonly string[]): Promise<number> {
  let command: CiCommand;
  try {
    command = parseCiArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n${HELP}\n`);
      return 2;
    }
    throw error;
  }
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  switch (command.kind) {
    case "help":
      process.stdout.write(`${HELP}\n`);
      return 0;
    case "migrations-appended":
      return migrationsAppended(command.base, command.head);
    case "module-key":
      process.stdout.write(`module-key=${moduleKey(command.commit)}\n`);
      return 0;
    case "typecheck-seed": {
      const inputs = readSeedInputs(root);
      const seed = seedKey(inputs, new Date());
      process.stderr.write(`typecheck-seed: ${seed.key}, from ${inputs.tsconfigs.size} tsconfig files, the catalogue's typescript and .nvmrc\n`);
      process.stdout.write(`${seedOutput(seed)}\n`);
      return 0;
    }
    case "typecheck-seed-age":
      process.stdout.write(`typecheck-seed-age: ${ageSeed(root).length} build info files set to ${SEED_AGE.toISOString()}\n`);
      return 0;
    case "frontend-performance-in":
      return frontendPerformanceWhere();
    case "last-green": {
      const api = gitHubApi(process.env.GITHUB_REPOSITORY, process.env.GH_TOKEN, process.env.GITHUB_API_URL, fetch);
      const { sha, log } = await lastGreen(command.head, {
        runs: () => listSuccessfulRuns(api, GATE_WORKFLOW, "main"),
        jobsOf: (runId) => listRunJobs(api, runId),
        git: runGit,
      });
      process.stderr.write(`${log}\n`);
      process.stdout.write(`sha=${sha ?? ""}\n`);
      return 0;
    }
    case "certified":
      return certify(command.commit, command.production);
    case "rust-changed":
    case "desktop-changed":
    case "desktop-lint-changed":
    case "browser-changed":
    case "bench-changed":
    case "box-pins-changed":
    case "selfhost-image-changed": {
      const changed = CHANGED[command.kind];
      const decision = changed.decide(command.before, command.after);
      process.stderr.write(`${decision.why}\n`);
      process.stdout.write(`${output(changed.output, decision)}\n`);
      if (command.kind === "desktop-changed") {
        const { systems, why } = desktopSystems(command.before, command.after);
        process.stderr.write(`${why}\n`);
        process.stdout.write(`desktop-systems=${JSON.stringify(systems)}\n`);
      }
      return 0;
    }
    case "biome-changed": {
      const targets = biomeTargets(changedPaths(command.before, command.after), fileIn(root));
      return checkWithBiome(targets, spawnBiome(root), (line) => process.stderr.write(`${line}\n`));
    }
    case "test-parts":
    case "test-parts-all": {
      // The test jobs check out the merge commit alone; main's ledger of client-protocol minors is compared here, where its parent is.
      if (command.kind === "test-parts") {
        process.stderr.write(`${checkLedger(runGit, command.before, command.after)}\n`);
      }
      const selection = testSelection(command, root);
      process.stderr.write(`${selection.why.join("\n")}\nProjects: ${selection.projects.join(", ")}\n`);
      const choice = shardChoice(root, selection);
      if (choice.affectedSeconds !== undefined) {
        process.stderr.write(`The change reaches tests of about ${Math.round(choice.affectedSeconds)} s in ${TIMINGS_PATH}.\n`);
      }
      process.stdout.write(`${testPartsOutput(selection, choice)}\n${quarantineOutput(selection, root)}\n`);
      return 0;
    }
    case "pipeline-pass":
      return pipelinePassed(command.branch, command.head);
    case "test-part":
      return runPart(root, parsePartRun(fromEnv("PART")));
    case "quarantine-run":
      return runQuarantine(root, parseQuarantineRun(fromEnv("QUARANTINE")));
    case "flaky-scan": {
      const api = gitHubApi(process.env.GITHUB_REPOSITORY, process.env.GH_TOKEN, process.env.GITHUB_API_URL, fetch);
      const day = (offset: number): string => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
      process.stdout.write(`${await flakyScan(api, root, { since: command.since ?? day(2), write: command.write, today: day(0) })}\n`);
      return 0;
    }
    case "timings-update": {
      const count = updateTimings(
        root,
        command.part,
        command.logs.map((log) => readFileSync(log, "utf8")),
      );
      process.stdout.write(`timings: ${count} files measured for ${command.part}\n`);
      return 0;
    }
    case "dev-red":
      return runDevRed();
    case "dev-gate-base":
      return runDevGateBase();
    case "dev-tests-base":
    case "dev-tests-failures":
    case "dev-tests-report":
      return runDevTests(command.kind, root);
    case "selfhost-image-base":
      return runSelfhostImageBase();
    case "main-red": {
      const api = gitHubApi(process.env.GITHUB_REPOSITORY, process.env.GH_TOKEN, process.env.GITHUB_API_URL, fetch);
      const rangeOf = async (redSha: string): Promise<string | undefined> => {
        const { sha: green } = await lastGreen(redSha, {
          runs: () => listSuccessfulRuns(api, GATE_WORKFLOW, "main"),
          jobsOf: (runId) => listRunJobs(api, runId),
          git: runGit,
        });
        return green === undefined ? "No earlier green full run is found, so the range is unknown." : rangeLine(green, redSha);
      };
      process.stderr.write(`${await mainRed(api, rangeOf)}\n`);
      return 0;
    }
    case "main-revert": {
      const api = gitHubApi(process.env.GITHUB_REPOSITORY, process.env.GH_TOKEN, process.env.GITHUB_API_URL, fetch);
      const server = (process.env.GITHUB_SERVER_URL ?? "https://github.com").replace(/\/+$/, "");
      const remote = `${server}/${api.repository}.git`;
      process.stderr.write(
        `${await mainRevert(api, { branch: command.branch, dryRun: command.dryRun, dispatch: command.dispatch, now: Date.now(), remote })}\n`,
      );
      return 0;
    }
    case "checks-passed":
      return checksPassed();
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`ci: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
