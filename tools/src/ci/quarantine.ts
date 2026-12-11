import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROJECTS, runVitest } from "./tests.ts";

/** Where the quarantine list is checked in, from the repository's root. */
export const FLAKY_PATH = "tools/ci/flaky.json";

/** One run of the CI workflow and one attempt of it, as GitHub numbers them. */
export interface RunAttempt {
  readonly run: number;
  readonly attempt: number;
  /**
   * The try within the attempt's job, from 1, when the job itself ran the test again (flaky.ts) rather than GitHub running the attempt again.
   * Left out, the attempt is the one try.
   */
  readonly try?: number;
}

/**
 * The proof that a test flakes: the same commit, a run attempt of it that failed the test, and another attempt of the same commit that passed
 * it. Both attempts are of one commit, so no change of code separates them.
 */
export interface Evidence {
  readonly sha: string;
  readonly red: RunAttempt;
  readonly green: RunAttempt;
  /** What the red attempt said, as the log shows it. */
  readonly failure: string;
  /** Where to find it, and anything the list's reader should know (a fix that landed since, what the failure looked like). */
  readonly note: string;
}

/** A test that flakes: it runs outside the required jobs, with one retry, until it is fixed and the entry deleted. */
export interface Quarantined {
  /** The test file, from the repository's root. */
  readonly file: string;
  /** The describe blocks around the test, outermost first. */
  readonly suite: readonly string[];
  /** The test's own title. */
  readonly test: string;
  /** The day the entry was added, YYYY-MM-DD. */
  readonly added: string;
  readonly evidence: readonly Evidence[];
}

const COMMIT = /^[0-9a-f]{40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>)[name] : undefined;
}

const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function attemptOf(value: unknown, where: string): RunAttempt {
  const run = field(value, "run");
  const attempt = field(value, "attempt");
  if (!count(run) || !count(attempt)) {
    throw new Error(`${where} needs the run's id and the attempt's number, both whole numbers from 1`);
  }
  const tries = field(value, "try");
  if (tries !== undefined && !count(tries)) {
    throw new Error(`${where}: try is the job's try from 1`);
  }
  return { run, attempt, ...(tries === undefined ? {} : { try: tries }) };
}

function evidenceOf(value: unknown, where: string): Evidence {
  const sha = field(value, "sha");
  const failure = field(value, "failure");
  const note = field(value, "note");
  if (typeof sha !== "string" || !COMMIT.test(sha)) {
    throw new Error(`${where} needs the commit both attempts ran, as its full id`);
  }
  if (!text(failure) || !text(note)) {
    throw new Error(`${where} needs what the red attempt said (failure) and a note`);
  }
  const red = attemptOf(field(value, "red"), `${where}: red`);
  const green = attemptOf(field(value, "green"), `${where}: green`);
  if (red.run === green.run && red.attempt === green.attempt && (red.try ?? 1) === (green.try ?? 1)) {
    throw new Error(`${where}: red and green are the same attempt, which proves nothing`);
  }
  return { sha, red, green, failure, note };
}

/**
 * The quarantine list, read strictly: a malformed file throws, which fails the required jobs that read it, never runs a test outside them
 * on a guess. An entry without evidence is malformed: the evidence is a red and a green attempt of one commit (`Evidence`).
 */
export function parseFlaky(json: string): Quarantined[] {
  const parsed: unknown = JSON.parse(json);
  const entries = field(parsed, "quarantined");
  if (!Array.isArray(entries)) {
    throw new Error(`${FLAKY_PATH} needs a "quarantined" list`);
  }
  const seen = new Set<string>();
  return entries.map((entry: unknown, at) => {
    const where = `${FLAKY_PATH} entry ${at + 1}`;
    const file = field(entry, "file");
    const suite = field(entry, "suite");
    const test = field(entry, "test");
    const added = field(entry, "added");
    const evidence = field(entry, "evidence");
    if (!text(file) || !text(test) || !Array.isArray(suite) || !suite.every(text)) {
      throw new Error(`${where} needs the test's file, its suite (a list of titles) and its title`);
    }
    if (typeof added !== "string" || !DAY.test(added)) {
      throw new Error(`${where} needs the day it was added (YYYY-MM-DD)`);
    }
    if (!Array.isArray(evidence) || evidence.length === 0) {
      throw new Error(`${where} (${test}) has no evidence: a quarantined test needs a red and a green attempt of one commit`);
    }
    const found: Quarantined = {
      file,
      suite: suite as string[],
      test,
      added,
      evidence: evidence.map((one: unknown, index) => evidenceOf(one, `${where} evidence ${index + 1}`)),
    };
    projectOf(found.file);
    const name = `${found.file} ${fullName(found)}`;
    if (seen.has(name)) {
      throw new Error(`${where} repeats ${name}`);
    }
    seen.add(name);
    return found;
  });
}

/** The quarantine list of the checkout at `root`. */
export function readFlaky(root: string): Quarantined[] {
  return parseFlaky(readFileSync(join(root, FLAKY_PATH), "utf8"));
}

/** The name Vitest matches `-t` against: the describe titles and the test's, joined by a space. */
export function fullName(entry: Pick<Quarantined, "suite" | "test">): string {
  return [...entry.suite, entry.test].join(" ");
}

/** The Vitest project (its folder, a key of PROJECTS) that runs a test file: the deepest one holding it. */
export function projectOf(file: string): string {
  const holding = Object.keys(PROJECTS)
    .filter((dir) => file.startsWith(`${dir}/`))
    .sort((a, b) => b.length - a.length);
  const [project] = holding;
  if (project === undefined) {
    throw new Error(`${file} is in no Vitest project`);
  }
  return project;
}

const escapeRegExp = (name: string): string => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A `-t` pattern for exactly these tests, by their full names. */
export function onlyPattern(entries: readonly Pick<Quarantined, "suite" | "test">[]): string {
  return `^(?:${entries.map((entry) => escapeRegExp(fullName(entry))).join("|")})$`;
}

/** A `-t` pattern for every test but these. */
export function exceptPattern(entries: readonly Quarantined[]): string {
  return `^(?!(?:${entries.map((entry) => escapeRegExp(fullName(entry))).join("|")})$)`;
}

/** What the required jobs add to `vitest run` for the projects they run: leave out the quarantined tests of those projects, and no other. */
export function requiredArgs(entries: readonly Quarantined[], projects: readonly string[]): string[] {
  const here = entries.filter((entry) => projects.includes(projectOf(entry.file)));
  return here.length === 0 ? [] : ["-t", exceptPattern(here)];
}

/** The quarantine job's matrix entry: what to run, and in which projects. */
export interface QuarantineRun {
  readonly name: "quarantine";
  readonly projects: readonly string[];
  readonly files: readonly string[];
  readonly pattern: string;
  /** The quarantined tests, for the log. */
  readonly tests: readonly string[];
}

/** gate.yml's quarantine matrix, as JSON: one entry holding the quarantined tests of the projects the change selected, or none. */
export function quarantineRuns(entries: readonly Quarantined[], selected: readonly string[]): QuarantineRun[] {
  const here = entries.filter((entry) => selected.includes(projectOf(entry.file)));
  if (here.length === 0) {
    return [];
  }
  return [
    {
      name: "quarantine",
      projects: [...new Set(here.map((entry) => projectOf(entry.file)))].sort(),
      files: [...new Set(here.map((entry) => entry.file))].sort(),
      pattern: onlyPattern(here),
      tests: here.map((entry) => `${entry.file}: ${fullName(entry)}`),
    },
  ];
}

/** Reads the quarantine job's matrix entry, as the job gets it. */
export function parseQuarantineRun(json: string): QuarantineRun {
  const run: unknown = JSON.parse(json);
  const projects = field(run, "projects");
  const files = field(run, "files");
  const pattern = field(run, "pattern");
  const tests = field(run, "tests");
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.every(text);
  if (!strings(projects) || !strings(files) || !text(pattern) || !strings(tests)) {
    throw new Error("a quarantine run needs its projects, files, pattern and tests");
  }
  return { name: "quarantine", projects, files, pattern, tests };
}

/** `vitest run` for the quarantine job: the files of the quarantined tests, in their projects, and only those tests. */
export function quarantineArgs(run: QuarantineRun): string[] {
  const projects = run.projects.map((dir) => {
    const name = PROJECTS[dir];
    if (name === undefined) {
      throw new Error(`${dir} is no Vitest project`);
    }
    return ["--project", name];
  });
  return ["run", ...projects.flat(), ...run.files, "-t", run.pattern];
}

/** An annotation that GitHub shows on the run's page, so that the retry and its outcome are read without opening the log. */
const warning = (title: string, message: string): string => `::warning title=${title}::${message.replace(/\r?\n/g, "%0A")}\n`;

/**
 * Runs Vitest for the quarantine job and counts what passed: a run that passed no test fails. Vitest exits 0 when its `-t` pattern matches
 * nothing (a test renamed, or moved into another describe), which would leave the quarantine job green while it covers nothing.
 */
export function runCounting(root: string, args: readonly string[], write: (text: string) => void): number {
  const report = join(mkdtempSync(join(tmpdir(), "quarantine-")), "report.json");
  const status = runVitest(root, [...args, "--reporter=default", "--reporter=json", `--outputFile.json=${report}`]).status ?? 1;
  if (status !== 0) {
    return status;
  }
  const passed = field(JSON.parse(readFileSync(report, "utf8")), "numPassedTests");
  if (passed === 0) {
    write(warning("quarantine matched no test", `Vitest ran no test for the pattern, so the list names a test that is gone or renamed:\n${args.join(" ")}`));
    return 1;
  }
  return 0;
}

/**
 * Runs the quarantined tests, and once more if they fail, logging both attempts and what came of the retry. The job that runs it is not a
 * required check and does not fail the workflow (`continue-on-error`), so its exit status only colours its own step.
 */
export function runQuarantine(
  root: string,
  run: QuarantineRun,
  write: (text: string) => void = (chunk) => process.stderr.write(chunk),
  vitest: (args: readonly string[]) => number = (args) => runCounting(root, args, write),
): number {
  const args = quarantineArgs(run);
  const attempts = 2;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    write(`quarantine: attempt ${attempt} of ${attempts}: vitest ${args.join(" ")}\n`);
    const status = vitest(args);
    if (status === 0) {
      if (attempt > 1) {
        write(
          warning(
            "quarantined test flaked",
            `Passed on the retry, after failing the first attempt (a flake, as listed in ${FLAKY_PATH}):\n${run.tests.join("\n")}`,
          ),
        );
      }
      write(`quarantine: passed on attempt ${attempt}\n`);
      return 0;
    }
    write(
      warning(`quarantine attempt ${attempt} failed`, `Vitest exited with ${status}.${attempt < attempts ? " Retrying once." : ""}\n${run.tests.join("\n")}`),
    );
  }
  write(warning("quarantined test failed twice", `It failed the retry too, so it may be broken, not flaky:\n${run.tests.join("\n")}`));
  return 1;
}
