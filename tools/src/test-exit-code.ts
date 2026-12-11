import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runVitest } from "./ci/tests.ts";

// Proves that a failing test fails `vitest run`: a package's process exit hook once made Vitest exit 0 whatever the tests did, and CI passed.
// Runs the repository's Vitest config on one test file from each project, so every project's pool, plugins and global setup load as they do
// in `pnpm test`, with every test skipped but a fixture told to fail, and expects a non-zero exit with only the fixture failed. It runs Vitest
// as CI's test parts do (runVitest), and gate.yml's checks job fails when any part fails, so the proof holds for the split run too.

/** The fixture's name, in `test-exit-code.test.ts`; only regex-safe characters, as it goes into `--testNamePattern`. */
export const FIXTURE_NAME = "exit code guard fixture fails when told to";
/** Set to `fail` in the guard's run only. */
export const FIXTURE_SWITCH = "SYLO_EXIT_CODE_FIXTURE";

export interface ListedFile {
  readonly file: string;
  readonly projectName: string;
}

/** The fixture, and one test file from every other project. */
export function filesToRun(listed: readonly ListedFile[], fixture: string): string[] {
  const byProject = new Map<string, string>();
  for (const { file, projectName } of listed) {
    if (resolve(file) === resolve(fixture)) {
      byProject.set(projectName, fixture);
    } else if (!byProject.has(projectName)) {
      byProject.set(projectName, file);
    }
  }
  return [...new Set([fixture, ...byProject.values()].map((file) => resolve(file)))];
}

interface TestFileResult {
  readonly name: string;
  readonly status: string;
  readonly message?: string;
  readonly assertionResults: readonly { readonly fullName: string; readonly status: string }[];
}

export interface JsonReport {
  readonly testResults: readonly TestFileResult[];
}

/** What's wrong with the guard's run, given Vitest's exit status and JSON report; empty when the exit code held. */
export function exitCodeProblems(status: number | null, report: JsonReport | undefined): string[] {
  if (report === undefined) {
    return [`Vitest wrote no report (exit status ${status ?? "none"}), so the guard's run never finished`];
  }
  const problems: string[] = [];
  const failedTests = report.testResults.flatMap((file) => file.assertionResults.filter((test) => test.status === "failed").map((test) => test.fullName));
  const failedFiles = report.testResults.filter((file) => file.status === "failed");
  if (failedTests.length !== 1 || failedTests[0] !== FIXTURE_NAME || failedFiles.length !== 1) {
    const others = failedFiles.map((file) => `${file.name}${file.message === undefined || file.message === "" ? "" : `: ${file.message}`}`);
    problems.push(`expected only the fixture to fail, but the failed tests were [${failedTests.join(", ")}] in [${others.join(", ")}]`);
  }
  if (status === 0) {
    problems.push("Vitest exited 0 although a test failed: something in its process swallowed the exit code");
  } else if (status === null) {
    problems.push("Vitest was killed before it exited");
  }
  return problems;
}

function parseReport(path: string): JsonReport | undefined {
  try {
    const report: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof report === "object" && report !== null && "testResults" in report && Array.isArray(report.testResults) ? (report as JsonReport) : undefined;
  } catch {
    return undefined;
  }
}

function main(): number {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const fixture = fileURLToPath(new URL("test-exit-code.test.ts", import.meta.url));
  const scratch = mkdtempSync(join(tmpdir(), "sylo-exit-code-"));
  try {
    const listFile = join(scratch, "files.json");
    const list = runVitest(root, ["list", "--filesOnly", `--json=${listFile}`], { capture: true });
    if (list.status !== 0) {
      console.error(`test-exit-code: \`vitest list\` failed (exit status ${list.status ?? "none"})\n${list.stdout}${list.stderr}`);
      return 1;
    }
    const listed = JSON.parse(readFileSync(listFile, "utf8")) as ListedFile[];
    const files = filesToRun(listed, fixture).map((file) => relative(root, file).replaceAll("\\", "/"));
    const reportFile = join(scratch, "report.json");
    const args = ["run", "--reporter=json", `--outputFile=${reportFile}`, `--testNamePattern=^${FIXTURE_NAME}$`, ...files];
    const run = runVitest(root, args, { capture: true, env: { ...process.env, [FIXTURE_SWITCH]: "fail" } });
    const problems = exitCodeProblems(run.status, parseReport(reportFile));
    if (problems.length > 0) {
      console.error(`test-exit-code: ${problems.join("\n")}\n\nVitest's output:\n${run.stdout}${run.stderr}`);
      return 1;
    }
    console.log(`test-exit-code: a failing test made Vitest exit ${run.status}, with ${files.length} files from every project loaded`);
    return 0;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  process.exitCode = main();
}
