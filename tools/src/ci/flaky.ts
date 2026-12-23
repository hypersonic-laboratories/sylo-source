import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { GitHubApi } from "../deploy/github.ts";
import { filesRun, notRun } from "./balance.ts";
import { judge, KNOWN_RED_PATH, loadId, testId } from "./known-red.ts";
import { FLAKY_PATH, fullName, parseFlaky, projectOf, type Quarantined, readFlaky } from "./quarantine.ts";
import { type PartRun, vitestArgs } from "./tests.ts";

/**
 * Catching a flake as it happens, and turning what was caught into a quarantine entry.
 *
 * Automatic: a test part that fails runs the failed tests once more in the same job; when every one passes, the part passes, and each test is
 * recorded as an annotation on the job (`record`). Not automatic: `flaky-scan` reads those annotations through the API and proposes the change to
 * tools/ci/flaky.json, which a job on a maintainer's machine commits as a pull request, because a run cannot re-run itself, and a pull request the
 * workflow's own token makes gets no CI. Nothing here writes to main.
 */

/** The title of the annotation a flake is recorded under: `flaky-scan` reads annotations with this title and no other. */
export const FLAKE_TITLE = "flaky test";
/** A part that fails more tests than this is broken, not flaky: nothing is retried. */
export const MAX_RETRIED = 20;
/** The title of the one annotation that names every test that failed and every file that failed to load: the batch reads it to bisect. */
export const FAILED_TITLE = "tests-failed";
const REPORTERS = ["--reporter=default", "--reporter=json"];
/** The reporter that counts unhandled errors, which the JSON report leaves out (unhandled-reporter.ts). */
const UNHANDLED_REPORTER = fileURLToPath(new URL("./unhandled-reporter.ts", import.meta.url));

/** One test that failed and then passed in one job: the evidence a quarantine entry needs, as the annotation carries it. */
export interface FlakeRecord {
  readonly sha: string;
  readonly run: number;
  readonly attempt: number;
  /** The test part's job, `edge 3/8`. */
  readonly job: string;
  readonly file: string;
  readonly suite: readonly string[];
  readonly test: string;
  /** The first line of what the failing try said. */
  readonly failure: string;
}

/** A test the Vitest JSON report says failed. */
export interface FailedTest {
  readonly file: string;
  readonly suite: readonly string[];
  readonly test: string;
  readonly failure: string;
}

const object = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/**
 * The tests a Vitest JSON report says failed, or undefined when the failure is not only named tests (a file that didn't load, a failed
 * suite hook, an error between tests) or there are none or too many: only a failure that names its tests can be told apart from a broken one.
 */
export function failedTests(report: unknown, root: string): FailedTest[] | undefined {
  const failed: FailedTest[] = [];
  for (const result of list(object(report).testResults)) {
    const entry = object(result);
    const file = typeof entry.name === "string" ? relative(root, entry.name).split(sep).join("/") : "";
    const named = list(entry.assertionResults)
      .map(object)
      .filter((one) => one.status === "failed" && typeof one.title === "string");
    for (const one of named) {
      failed.push({ file, suite: strings(one.ancestorTitles), test: String(one.title), failure: (strings(one.failureMessages)[0] ?? "").split("\n")[0] ?? "" });
    }
    if (entry.status === "failed" && named.length === 0) {
      return undefined;
    }
  }
  return failed.length === 0 || failed.length > MAX_RETRIED ? undefined : failed;
}

/** Every failure a Vitest JSON report holds, with no cap: the named failed tests, the files that failed with none named (they didn't load, or a hook failed), and the passed ids. */
export interface Failures {
  readonly tests: FailedTest[];
  readonly loads: string[];
  readonly passed: Set<string>;
}

function addFile(found: Failures, entry: Record<string, unknown>, root: string): void {
  const file = typeof entry.name === "string" ? relative(root, entry.name).split(sep).join("/") : "";
  let failed = false;
  for (const one of list(entry.assertionResults).map(object)) {
    if (typeof one.title !== "string") {
      continue;
    }
    if (one.status === "passed") {
      found.passed.add(testId(file, strings(one.ancestorTitles), one.title));
    } else if (one.status === "failed") {
      failed = true;
      found.tests.push({ file, suite: strings(one.ancestorTitles), test: one.title, failure: (strings(one.failureMessages)[0] ?? "").split("\n")[0] ?? "" });
    }
  }
  if (entry.status === "failed" && !failed) {
    found.loads.push(file);
  }
}

/** The failures of a report, or undefined when it isn't a report (the run died before it wrote one). */
export function failures(report: unknown, root: string): Failures | undefined {
  const results = object(report).testResults;
  if (!Array.isArray(results)) {
    return undefined;
  }
  const found: Failures = { tests: [], loads: [], passed: new Set() };
  for (const result of results) {
    addFile(found, object(result), root);
  }
  return found;
}

const idOf = (test: FailedTest): string => testId(test.file, test.suite, test.test);

/** An annotation, with the characters GitHub's workflow commands read escaped. */
const annotate = (title: string, message: string): string =>
  `::warning title=${title}::${message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}\n`;

/** The annotation that records a flake on the job: a title `flaky-scan` looks for and the record as one line of JSON. */
export function record(flake: FlakeRecord): string {
  return annotate(FLAKE_TITLE, JSON.stringify(flake));
}

/** A record read back from an annotation's message, or undefined for one that isn't a well-formed flake record. */
export function parseRecord(message: string): FlakeRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return undefined;
  }
  const one = object(parsed);
  const whole = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
  if (
    typeof one.sha !== "string" ||
    !/^[0-9a-f]{40}$/.test(one.sha) ||
    !whole(one.run) ||
    !whole(one.attempt) ||
    !text(one.job) ||
    !text(one.file) ||
    !text(one.test) ||
    !Array.isArray(one.suite) ||
    !one.suite.every(text) ||
    typeof one.failure !== "string"
  ) {
    return undefined;
  }
  return {
    sha: one.sha,
    run: one.run,
    attempt: one.attempt,
    job: one.job,
    file: one.file,
    suite: one.suite,
    test: one.test,
    failure: one.failure.slice(0, 300),
  };
}

/** What the retrying part runs and writes: Vitest, the log, the environment (the run's ids) and the job summary. */
export interface RetryIo {
  /** Runs Vitest with `env` added to the environment. */
  readonly vitest: (args: readonly string[], env: Readonly<Record<string, string>>) => number;
  readonly write: (text: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly readReport: (path: string) => unknown;
  /** How many unhandled errors the reporter wrote to `path`, or undefined when it wrote nothing (the run didn't reach its end). */
  readonly readUnhandled: (path: string) => number | undefined;
  readonly summarize: (markdown: string) => void;
}

export function retryIo(run: (args: readonly string[], env: NodeJS.ProcessEnv) => number): RetryIo {
  return {
    vitest: (args, env) => run(args, { ...process.env, ...env }),
    write: (text) => process.stderr.write(text),
    env: process.env,
    readReport: (path) => {
      try {
        return JSON.parse(readFileSync(path, "utf8")) as unknown;
      } catch {
        return undefined;
      }
    },
    readUnhandled: (path) => {
      try {
        return Number(readFileSync(path, "utf8"));
      } catch {
        return undefined;
      }
    },
    summarize: (markdown) => {
      const path = process.env.GITHUB_STEP_SUMMARY;
      if (path !== undefined && path !== "") {
        appendFileSync(path, markdown);
      }
    },
  };
}

/** Whether the report lacks a file the run was given, naming each in an annotation. */
function lacksFiles(files: readonly string[], report: unknown, root: string, io: RetryIo): boolean {
  const missing = notRun(files, report, root);
  if (missing.length > 0) {
    const said = `Vitest was given ${files.length} test files and its report lacks ${missing.length}, so the part fails:`;
    io.write(annotate("tests not run", `${said}\n${missing.join("\n")}`));
  }
  return missing.length > 0;
}

/**
 * A test part's run with one retry of what failed. When Vitest fails on named tests and files that didn't load alone, those files (and no others) run
 * once more in the same job; if every one passes, the part passes, each file is logged `flaky: passed on retry` and each failed test is recorded as a
 * flake (annotation and job summary) for `flaky-scan`. More than MAX_RETRIED files, or a file that fails the retry too, fails the part, as a failure
 * always did: a file that fails twice on one commit is broken. `args` is the part's `vitest run` (its quarantined tests already left out).
 *
 * Whatever failed is named first, in one `tests-failed` annotation with no cap (`file::full name`, `file::<load>` for a file that didn't load). A
 * failure whose ids are all in `known` (tools/ci/known-red.json as the change's base holds it) passes the part with a warning; only ids outside it
 * are retried or fail the part. An unhandled error, or a report with no failure in it, fails the part whatever the list holds. So does a report that lacks one
 * of `files`, the test files `args` gives Vitest as filters: it ignores a filter that matches nothing, and the run would pass without that file's tests.
 */
export function runRetrying(
  run: Pick<PartRun, "name" | "projects">,
  root: string,
  args: readonly string[],
  io: RetryIo,
  known: ReadonlySet<string> = new Set(),
  files: readonly string[] = [],
): number {
  const dir = mkdtempSync(join(tmpdir(), "part-"));
  const first = join(dir, "first.json");
  const unhandled = join(dir, "unhandled.txt");
  const status = io.vitest([...args, ...REPORTERS, `--reporter=${UNHANDLED_REPORTER}`, `--outputFile.json=${first}`], { SYLO_UNHANDLED_FILE: unhandled });
  const report = io.readReport(first);
  const seen = failures(report, root);
  const stale = [...(seen?.passed ?? [])].filter((id) => known.has(id));
  if (stale.length > 0) {
    io.write(annotate("known-red-stale", `These pass now: remove them from ${KNOWN_RED_PATH}:\n${stale.join("\n")}`));
  }
  // A run that died before its report is a failure of its own, below.
  const lacks = (status === 0 || seen !== undefined) && lacksFiles(files, report, root, io);
  if (status === 0) {
    return lacks ? 1 : 0;
  }
  const ids = seen === undefined ? [] : [...seen.tests.map(idOf), ...seen.loads.map(loadId)];
  if (seen === undefined || ids.length === 0) {
    io.write("flaky: Vitest failed and its report names no failing test or file, so the part fails.\n");
    return status;
  }
  // Written whatever follows, with no cap: the batch bisects exactly these ids (minus the known-red ones).
  io.write(annotate(FAILED_TITLE, ids.join("\n")));
  if (lacks) {
    return status;
  }
  // An unhandled error is no named test: only a run that reached its end and counted none is a failure of named tests and files alone.
  if (io.readUnhandled(unhandled) !== 0) {
    io.write("flaky: the run had an unhandled error, or never counted them, so the part fails.\n");
    return status;
  }
  const { fresh, known: old } = judge(ids, known);
  if (old.length > 0) {
    io.write(annotate("known-red", `${old.length} known-red failed, as ${KNOWN_RED_PATH} says they do:\n${old.join("\n")}`));
  }
  if (fresh.length === 0) {
    return 0;
  }
  // Whole files run again, not single tests: a flake often hangs on what an earlier test of its file left, and a file that didn't load has no test to name.
  const again = [
    ...new Set([
      ...seen.tests.filter((test) => fresh.includes(idOf(test))).map((test) => test.file),
      ...seen.loads.filter((file) => fresh.includes(loadId(file))),
    ]),
  ];
  if (again.length > MAX_RETRIED) {
    io.write(annotate("new-red", `${again.length} files failed that ${KNOWN_RED_PATH} on the base doesn't list, and nothing is retried:\n${fresh.join("\n")}`));
    return status;
  }
  return retryOnce(
    run,
    again,
    seen.tests.filter((test) => fresh.includes(idOf(test))),
    args,
    root,
    io,
    dir,
  );
}

/**
 * What the failed retry says: the files that failed again or never ran, not every file retried (one that passed the retry is a flake, and a reader fixing
 * "broken" files must not chase it), then the ones that passed it. A retry that failed with nothing named (it died, or an unhandled error) names them all.
 */
function failedTwice(files: readonly string[], after: Failures | undefined, ran: ReadonlySet<string>): string {
  const failedAgain = new Set([...(after?.tests.map((test) => test.file) ?? []), ...(after?.loads ?? [])]);
  const broken = files.filter((file) => failedAgain.has(file) || !ran.has(file));
  if (broken.length === 0) {
    return `The retry failed with no test or file named, so these are taken as broken, not flaky:\n${files.join("\n")}`;
  }
  const passed = files.filter((file) => !broken.includes(file));
  return `They failed the retry too, so they are broken, not flaky:\n${broken.join("\n")}${passed.length === 0 ? "" : `\nThese passed the retry (flaky, not broken):\n${passed.join("\n")}`}`;
}

/**
 * Runs the failed files once more, with the part's quarantine left out as it was: they pass the part and are logged as flaky when every file passes, and
 * fail it when any test of one fails again, or a file isn't in the retry's report (so it never ran).
 */
function retryOnce(
  run: Pick<PartRun, "name" | "projects">,
  files: readonly string[],
  named: readonly FailedTest[],
  args: readonly string[],
  root: string,
  io: RetryIo,
  dir: string,
): number {
  io.write(`flaky: ${files.length} file${files.length === 1 ? "" : "s"} failed, running them once more:\n${files.join("\n")}\n`);
  const second = join(dir, "second.json");
  const except = args.indexOf("-t");
  const retried = vitestArgs({ projects: run.projects }, [
    ...files,
    ...(except >= 0 ? ["-t", args[except + 1] ?? ""] : []),
    ...REPORTERS,
    `--outputFile.json=${second}`,
  ]);
  const again = io.vitest(retried, {});
  const result = io.readReport(second);
  const after = failures(result, root);
  const ran = filesRun(result, root);
  if (again !== 0 || after === undefined || after.tests.length > 0 || after.loads.length > 0 || notRun(files, result, root).length > 0) {
    io.write(annotate("test failed twice", failedTwice(files, after, ran)));
    return again === 0 ? 1 : again;
  }
  const { GITHUB_SHA: sha = "", GITHUB_RUN_ID: runId = "0", GITHUB_RUN_ATTEMPT: attempt = "1" } = io.env;
  for (const test of named) {
    io.write(
      record({ sha, run: Number(runId), attempt: Number(attempt), job: run.name, file: test.file, suite: test.suite, test: test.test, failure: test.failure }),
    );
  }
  for (const file of files) {
    io.write(`flaky: passed on retry: ${file}\n`);
  }
  io.write(annotate("tests flaked", `Failed once and passed on the retry in the same job, so the part passed:\n${files.join("\n")}`));
  io.summarize(
    `### Flaky tests in ${run.name}\n\nThese files failed and then passed on the same commit, so the part passed. \`flaky-scan\` proposes the tests among them for ${FLAKY_PATH}.\n\n${files.map((file) => `- ${file}`).join("\n")}\n`,
  );
  return 0;
}

// ---- Reading what the jobs recorded, and proposing the quarantine ----

async function get(api: GitHubApi, path: string): Promise<unknown> {
  const response = await api.fetch(`${api.baseUrl}/repos/${api.repository}/${path}`, {
    headers: { authorization: `Bearer ${api.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== 200) {
    throw new Error(`GET ${path.split("?")[0]} failed with HTTP ${response.status}`);
  }
  return await response.json();
}

/** The workflows whose test jobs carry flake annotations, and the runs read at most for each. */
const SCANNED = ["gate.yml"];
const MAX_RUN_PAGES = 3;
const TEST_JOB = /(?:^|\/ )tests \(/;

/** The head commits of the workflows' runs created since `since`: the check runs of their jobs hang from these. */
async function runCommits(api: GitHubApi, since: string): Promise<Set<string>> {
  const shas = new Set<string>();
  for (const workflow of SCANNED) {
    for (let page = 1; page <= MAX_RUN_PAGES; page++) {
      const query = new URLSearchParams({ created: `>=${since}`, per_page: "100", page: String(page) });
      const runs = list(object(await get(api, `actions/workflows/${workflow}/runs?${query}`)).workflow_runs);
      for (const run of runs) {
        const sha = object(run).head_sha;
        if (typeof sha === "string") {
          shas.add(sha);
        }
      }
      if (runs.length < 100) {
        break;
      }
    }
  }
  return shas;
}

/** The ids of a commit's test-part jobs that carry an annotation, which is where a flake record would be. */
async function annotatedTestJobs(api: GitHubApi, sha: string): Promise<number[]> {
  const checks = list(object(await get(api, `commits/${sha}/check-runs?per_page=100&filter=latest`)).check_runs).map(object);
  return checks
    .filter((one) => typeof one.name === "string" && TEST_JOB.test(one.name) && Number(object(one.output).annotations_count) > 0)
    .map((one) => Number(one.id))
    .filter((id) => Number.isSafeInteger(id));
}

/** Every flake the jobs of gate.yml's runs created since `since` (YYYY-MM-DD) recorded, once each. */
export async function collectFlakes(api: GitHubApi, since: string): Promise<FlakeRecord[]> {
  const found = new Map<string, FlakeRecord>();
  for (const sha of await runCommits(api, since)) {
    for (const job of await annotatedTestJobs(api, sha)) {
      for (const annotation of list(await get(api, `check-runs/${job}/annotations?per_page=100`)).map(object)) {
        const flake = annotation.title === FLAKE_TITLE && typeof annotation.message === "string" ? parseRecord(annotation.message) : undefined;
        if (flake !== undefined) {
          found.set(`${flake.run}/${flake.attempt}/${flake.file}/${flake.suite.join(" ")}/${flake.test}`, flake);
        }
      }
    }
  }
  return [...found.values()];
}

/** Why a test can't be quarantined as recorded (its file or title is gone or ambiguous), or undefined when the required jobs can leave it out by name. */
export function titleProblem(root: string, entry: Pick<Quarantined, "file" | "suite" | "test">): string | undefined {
  if (!existsSync(join(root, entry.file))) {
    return `${entry.file} doesn't exist`;
  }
  const titles = (path: string): string[] =>
    [...readFileSync(join(root, path), "utf8").matchAll(/\b(?:it|test|describe)(?:\.\w+)*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g)].map(([, , title = ""]) =>
      title.replace(/\\(["'`])/g, "$1"),
    );
  const own = titles(entry.file);
  if (![...entry.suite, entry.test].every((title) => own.includes(title))) {
    return `${entry.file} has no test titled so (the title is built, or the test moved)`;
  }
  const tests = execFileSync("git", ["-C", root, "ls-files", "*.test.ts", "*.test.tsx"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\n")
    .filter((path) => path !== "" && path !== entry.file);
  const sharing = tests.filter((path) => titles(path).includes(entry.test));
  return sharing.length === 0 ? undefined : `its title is shared with ${sharing[0]}, and the required jobs leave a test out by its name`;
}

/** What the scan proposes: the entries to add to the list, and the flaky tests it leaves out, each with why. */
export interface Proposal {
  readonly add: readonly Quarantined[];
  readonly left: readonly string[];
}

/**
 * The quarantine entries for recorded flakes: one per test, with the first record as its evidence (a red and a green try of one commit, in one
 * job), unless the list already holds the test or `problem` says the required jobs couldn't leave it out by name.
 */
export function propose(
  existing: readonly Quarantined[],
  flakes: readonly FlakeRecord[],
  today: string,
  problem: (entry: Pick<Quarantined, "file" | "suite" | "test">) => string | undefined,
): Proposal {
  const known = new Set(existing.map((entry) => `${entry.file} ${fullName(entry)}`));
  const add: Quarantined[] = [];
  const left: string[] = [];
  for (const flake of [...flakes].sort((a, b) => a.run - b.run || a.attempt - b.attempt)) {
    const name = `${flake.file} ${fullName(flake)}`;
    if (known.has(name)) {
      continue;
    }
    known.add(name);
    try {
      projectOf(flake.file);
    } catch (error) {
      left.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const why = problem(flake);
    if (why !== undefined) {
      left.push(`${name}: ${why}`);
      continue;
    }
    add.push({
      file: flake.file,
      suite: flake.suite,
      test: flake.test,
      added: today,
      evidence: [
        {
          sha: flake.sha,
          red: { run: flake.run, attempt: flake.attempt, try: 1 },
          green: { run: flake.run, attempt: flake.attempt, try: 2 },
          failure: flake.failure === "" ? "failed (the report gave no message)" : flake.failure,
          note: `ci run ${flake.run}, job 'tests (${flake.job})': failed its first try and passed the retry the job runs on a failure, on one commit.`,
        },
      ],
    });
  }
  return { add, left };
}

/** tools/ci/flaky.json with `add` appended, in the shape Biome keeps: short lists of strings on one line. */
export function withEntries(existing: readonly Quarantined[], add: readonly Quarantined[]): string {
  const json = JSON.stringify({ quarantined: [...existing, ...add] }, null, 2);
  const collapsed = json.replace(
    /\[\n\s+("(?:[^"\\\n]|\\.)*"(?:,\n\s+"(?:[^"\\\n]|\\.)*")*)\n\s+\]/g,
    (_, items: string) => `[${items.replace(/,\n\s+/g, ", ")}]`,
  );
  const written = `${collapsed}\n`;
  parseFlaky(written);
  return written;
}

/** Runs the scan over the checkout at `root`, writing the list when asked; returns what to print. */
export async function flakyScan(
  api: GitHubApi,
  root: string,
  options: { readonly since: string; readonly write: boolean; readonly today: string },
): Promise<string> {
  const flakes = await collectFlakes(api, options.since);
  const existing = readFlaky(root);
  const { add, left } = propose(existing, flakes, options.today, (entry) => titleProblem(root, entry));
  const lines = [`flaky-scan: ${flakes.length} recorded flake(s) since ${options.since}; ${add.length} to quarantine, ${left.length} left out.`];
  lines.push(...add.map((entry) => `+ ${entry.file}: ${fullName(entry)}`), ...left.map((why) => `- ${why}`));
  if (add.length > 0 && options.write) {
    writeFileSync(join(root, FLAKY_PATH), withEntries(existing, add));
    lines.push(`wrote ${FLAKY_PATH}; run pnpm format, then commit it as a pull request.`);
  }
  return lines.join("\n");
}
