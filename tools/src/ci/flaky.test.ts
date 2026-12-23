import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  collectFlakes,
  FLAKE_TITLE,
  type FlakeRecord,
  failedTests,
  flakyScan,
  MAX_RETRIED,
  parseRecord,
  propose,
  type RetryIo,
  record,
  runRetrying,
  withEntries,
} from "./flaky.ts";
import { parseFlaky, type Quarantined } from "./quarantine.ts";
import { runVitest } from "./tests.ts";

const reporterPath = fileURLToPath(new URL("./unhandled-reporter.ts", import.meta.url));

const ROOT = "/repo/";
const SHA = "ab".repeat(20);
const flake: FlakeRecord = {
  sha: SHA,
  run: 4242,
  attempt: 1,
  job: "edge 3/8",
  file: "apps/edge/src/alarm.test.ts",
  suite: ["the alarm"],
  test: "fires once (at most)",
  failure: "Error: timed out",
};
const failing = (title: string, file = "apps/edge/src/alarm.test.ts") => ({
  name: `${ROOT}${file}`,
  status: "failed",
  assertionResults: [
    { status: "passed", title: "other", ancestorTitles: [], failureMessages: [] },
    { status: "failed", title, ancestorTitles: ["the alarm"], failureMessages: ["Error: timed out\n  at x"] },
  ],
});

/** A fake Vitest: each call takes the next step's status and the JSON report it would write to --outputFile.json. */
function harness(steps: readonly { status: number; report?: unknown; unhandled?: number }[]) {
  const calls: string[][] = [];
  const reports = new Map<string, unknown>();
  const counts = new Map<string, number>();
  const out: string[] = [];
  const summary: string[] = [];
  const io: RetryIo = {
    vitest: (given, env) => {
      const step = steps[calls.length];
      calls.push([...given]);
      const target = given.find((arg) => arg.startsWith("--outputFile.json="))?.slice("--outputFile.json=".length);
      if (target !== undefined && step?.report !== undefined) {
        reports.set(target, step.report);
      }
      const unhandledFile = env.SYLO_UNHANDLED_FILE;
      if (unhandledFile !== undefined && step !== undefined) {
        counts.set(unhandledFile, step.unhandled ?? 0);
      }
      return step?.status ?? 99;
    },
    write: (text) => out.push(text),
    env: { GITHUB_SHA: SHA, GITHUB_RUN_ID: "4242", GITHUB_RUN_ATTEMPT: "1" },
    readReport: (path) => reports.get(path),
    readUnhandled: (path) => counts.get(path),
    summarize: (markdown) => summary.push(markdown),
  };
  return { io, calls, out, summary };
}
/** What Vitest reports for a file that ran and passed. */
const passedFile = (file = "apps/edge/src/alarm.test.ts") => ({
  name: `${ROOT}${file}`,
  status: "passed",
  assertionResults: [{ status: "passed", title: "ok", ancestorTitles: [], failureMessages: [] }],
});
const part = { name: "edge 3/8", projects: ["apps/edge"] };
const args = ["run", "--project", "edge (workerd)", "apps/edge/src/alarm.test.ts"];

describe("a part that retries what failed", () => {
  it("passes at once, with no retry, when Vitest passes", () => {
    const h = harness([{ status: 0 }]);
    expect(runRetrying(part, ROOT, args, h.io)).toBe(0);
    expect(h.calls).toHaveLength(1);
    expect(h.out).toEqual([]);
  });

  it("runs the failed files alone once more, passes when they pass, logs each as flaky and records each failed test as a flake on the job", () => {
    const h = harness([
      { status: 1, report: { testResults: [failing("fires once (at most)")] } },
      { status: 0, report: { testResults: [passedFile()] } },
    ]);
    expect(runRetrying(part, ROOT, args, h.io)).toBe(0);
    expect(h.calls).toHaveLength(2);
    const retry = h.calls[1] ?? [];
    expect(retry).toEqual(expect.arrayContaining(["--project", "edge (workerd)", "apps/edge/src/alarm.test.ts"]));
    expect(retry).not.toContain("apps/edge/src/other.test.ts");
    expect(retry).not.toContain("-t");
    expect(h.out).toContain("flaky: passed on retry: apps/edge/src/alarm.test.ts\n");
    const annotation = h.out.find((text) => text.startsWith(`::warning title=${FLAKE_TITLE}::`));
    expect(annotation).toBeDefined();
    expect(parseRecord(decodeURIComponent((annotation ?? "").slice(`::warning title=${FLAKE_TITLE}::`.length)))).toEqual({
      ...flake,
      failure: "Error: timed out",
    });
    expect(h.summary.join("")).toContain("edge 3/8");
  });

  it("fails the part when the retry fails too: a test that fails twice on one commit is broken", () => {
    const h = harness([
      { status: 1, report: { testResults: [failing("fires once (at most)")] } },
      { status: 1, report: { numPassedTests: 0 } },
    ]);
    expect(runRetrying(part, ROOT, args, h.io)).toBe(1);
    expect(h.out.some((text) => text.includes("test failed twice"))).toBe(true);
    expect(h.out.some((text) => text.includes(`title=${FLAKE_TITLE}`))).toBe(false);
  });

  it("names as broken only the files that failed the retry, and the ones that passed it as flaky", () => {
    const h = harness([
      { status: 1, report: { testResults: [failing("a"), failing("b", "apps/edge/src/other.test.ts")] } },
      { status: 1, report: { testResults: [passedFile(), failing("b", "apps/edge/src/other.test.ts")] } },
    ]);
    expect(runRetrying(part, ROOT, args, h.io)).toBe(1);
    const twice = decodeURIComponent(h.out.find((text) => text.includes("title=test failed twice")) ?? "");
    expect(twice).toContain("broken, not flaky:\napps/edge/src/other.test.ts\nThese passed the retry (flaky, not broken):\napps/edge/src/alarm.test.ts");
  });

  it("fails the part when the retry exits 0 without running the file, and when another test of the file fails the retry", () => {
    const missing = harness([
      { status: 1, report: { testResults: [failing("fires once (at most)")] } },
      { status: 0, report: { testResults: [passedFile("apps/edge/src/other.test.ts")] } },
    ]);
    expect(runRetrying(part, ROOT, args, missing.io)).toBe(1);
    const other = harness([
      { status: 1, report: { testResults: [failing("a")] } },
      { status: 1, report: { testResults: [failing("b")] } },
    ]);
    expect(runRetrying(part, ROOT, args, other.io)).toBe(1);
    expect(other.out.some((text) => text.includes(`title=${FLAKE_TITLE}`))).toBe(false);
  });

  it("keeps the part's quarantine out of the retry, and runs a file that failed alone", () => {
    const quarantined = [...args, "-t", "^(?!the alarm quarantined)"];
    const h = harness([
      { status: 1, report: { testResults: [failing("a")] } },
      { status: 0, report: { testResults: [passedFile()] } },
    ]);
    expect(runRetrying(part, ROOT, quarantined, h.io)).toBe(0);
    const retry = h.calls[1] ?? [];
    expect(retry[retry.indexOf("-t") + 1]).toBe("^(?!the alarm quarantined)");
    expect(retry).toContain("apps/edge/src/alarm.test.ts");
  });

  it("runs a file that didn't load once more, and fails the part when it still doesn't load or when too many files failed", () => {
    const load = { testResults: [{ name: `${ROOT}apps/edge/src/x.test.ts`, status: "failed", assertionResults: [] }] };
    const flaked = harness([
      { status: 1, report: load },
      { status: 0, report: { testResults: [passedFile("apps/edge/src/x.test.ts")] } },
    ]);
    expect(runRetrying(part, ROOT, args, flaked.io)).toBe(0);
    expect(flaked.out).toContain("flaky: passed on retry: apps/edge/src/x.test.ts\n");
    const loading = harness([
      { status: 1, report: load },
      { status: 1, report: load },
    ]);
    expect(runRetrying(part, ROOT, args, loading.io)).toBe(1);
    expect(loading.calls).toHaveLength(2);
    const files = Array.from({ length: MAX_RETRIED + 1 }, (_, at) => `apps/edge/src/f${at}.test.ts`);
    const many = harness([{ status: 1, report: { testResults: files.map((file) => failing("t", file)) } }]);
    expect(runRetrying(part, ROOT, args, many.io)).toBe(1);
    expect(many.calls).toHaveLength(1);
    const none = harness([{ status: 1 }]);
    expect(runRetrying(part, ROOT, args, none.io)).toBe(1);
    expect(none.calls).toHaveLength(1);
  });

  // The batch bisects what this names: a red past MAX_RETRIED, or with a file that didn't load, used to name nothing.
  it("names every failing test and every file that failed to load in one tests-failed annotation, past the retry's cap", () => {
    const report = {
      testResults: [
        ...Array.from({ length: 25 }, (_, at) => failing(`t${at}`, `apps/edge/src/f${at % 5}.test.ts`)),
        { name: `${ROOT}apps/edge/src/broken.test.ts`, status: "failed", assertionResults: [] },
      ],
    };
    const h = harness([
      { status: 1, report },
      { status: 1, report },
    ]);
    expect(runRetrying(part, ROOT, args, h.io)).toBe(1);
    expect(h.calls).toHaveLength(2);
    const lines = h.out.filter((text) => text.startsWith("::warning title=tests-failed::"));
    expect(lines).toHaveLength(1);
    const ids = decodeURIComponent((lines[0] ?? "").slice("::warning title=tests-failed::".length).trim()).split("\n");
    expect(ids).toHaveLength(26);
    expect(ids).toContain("apps/edge/src/f0.test.ts::the alarm t0");
    expect(ids).toContain("apps/edge/src/broken.test.ts::<load>");
  });

  it("names the failing tests of a run with an unhandled error too, though it fails the part", () => {
    const h = harness([{ status: 1, report: { testResults: [failing("a")] }, unhandled: 2 }]);
    expect(runRetrying(part, ROOT, args, h.io)).toBe(1);
    expect(h.out.some((text) => text.startsWith("::warning title=tests-failed::"))).toBe(true);
  });

  it("passes a part whose every failure is known-red, warning of them, and fails on one that isn't", () => {
    const report = { testResults: [failing("a"), failing("b")] };
    const known = new Set(["apps/edge/src/alarm.test.ts::the alarm a", "apps/edge/src/alarm.test.ts::the alarm b"]);
    const allKnown = harness([{ status: 1, report }]);
    expect(runRetrying(part, ROOT, args, allKnown.io, known)).toBe(0);
    expect(allKnown.calls).toHaveLength(1);
    expect(allKnown.out.some((text) => text.includes("title=known-red::"))).toBe(true);
    const oneNew = harness([
      { status: 1, report: { testResults: [failing("a"), failing("c")] } },
      { status: 1, report: { numPassedTests: 0 } },
    ]);
    expect(runRetrying(part, ROOT, args, oneNew.io, known)).toBe(1);
    // Only the new failure's file is retried.
    expect(oneNew.calls[1]).toContain("apps/edge/src/alarm.test.ts");
  });

  it("fails on a file that didn't load when the list names only tests of it, and says which known reds now pass", () => {
    const known = new Set(["apps/edge/src/x.test.ts::the alarm a"]);
    const stillLoading = { testResults: [{ name: `${ROOT}apps/edge/src/x.test.ts`, status: "failed", assertionResults: [] }] };
    const loading = harness([
      { status: 1, report: stillLoading },
      { status: 1, report: stillLoading },
    ]);
    expect(runRetrying(part, ROOT, args, loading.io, known)).toBe(1);
    const passing = harness([
      {
        status: 0,
        report: {
          testResults: [
            { name: `${ROOT}apps/edge/src/x.test.ts`, status: "passed", assertionResults: [{ status: "passed", title: "a", ancestorTitles: ["the alarm"] }] },
          ],
        },
      },
    ]);
    expect(runRetrying(part, ROOT, args, passing.io, known)).toBe(0);
    expect(passing.out.some((text) => text.includes("title=known-red-stale::"))).toBe(true);
  });

  it("retries nothing when the run had an unhandled error besides the named failure, or never counted them", () => {
    const failed = { testResults: [failing("fires once (at most)")] };
    const withError = harness([{ status: 1, report: failed, unhandled: 1 }]);
    expect(runRetrying(part, ROOT, args, withError.io)).toBe(1);
    expect(withError.calls).toHaveLength(1);
    const uncounted = harness([{ status: 1, report: failed }]);
    expect(runRetrying(part, ROOT, args, { ...uncounted.io, readUnhandled: () => undefined })).toBe(1);
    expect(uncounted.calls).toHaveLength(1);
  });

  it("counts a real run's unhandled errors, which Vitest's JSON report leaves out", () => {
    const dir = mkdtempSync(join(tmpdir(), "unhandled-"));
    writeFileSync(join(dir, "vitest.config.mjs"), "export default { test: { globals: true } };\n");
    writeFileSync(
      join(dir, "late.test.mjs"),
      'it("passes, then throws after", async () => { setTimeout(() => { throw new Error("late"); }, 5); await new Promise((done) => setTimeout(done, 60)); });\n',
    );
    const count = join(dir, "count.txt");
    const run = runVitest(
      fileURLToPath(new URL("../../../", import.meta.url)),
      ["run", "--root", dir, "--reporter=json", `--reporter=${reporterPath}`, `--outputFile.json=${join(dir, "r.json")}`],
      {
        env: { ...process.env, SYLO_UNHANDLED_FILE: count },
        capture: true,
      },
    );
    expect(run.status).toBe(1);
    expect(readFileSync(count, "utf8")).toBe("1");
    expect(JSON.parse(readFileSync(join(dir, "r.json"), "utf8")).success).toBe(true);
  }, 60_000);

  it("reads the failed tests of a report, a failing file with none named as unreadable", () => {
    expect(failedTests({ testResults: [failing("a")] }, ROOT)).toEqual([
      { file: "apps/edge/src/alarm.test.ts", suite: ["the alarm"], test: "a", failure: "Error: timed out" },
    ]);
    expect(failedTests({ testResults: [] }, ROOT)).toBeUndefined();
    expect(failedTests({ testResults: [failing("a"), { name: `${ROOT}x.test.ts`, status: "failed", assertionResults: [] }] }, ROOT)).toBeUndefined();
  });

  it("records a flake as one line that survives GitHub's command escaping", () => {
    const line = record({ ...flake, failure: "100% sure\nsecond line" });
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    expect(parseRecord(JSON.stringify(flake))).toEqual(flake);
    expect(parseRecord("not json")).toBeUndefined();
    expect(parseRecord(JSON.stringify({ ...flake, sha: "abc" }))).toBeUndefined();
  });
});

describe("a part given test files", () => {
  const files = ["apps/edge/src/alarm.test.ts", "apps/edge/src/b.test.ts"];
  const given = ["run", "--project", "edge (workerd)", ...files];

  it("passes when the report holds every one, and fails when it lacks one, though Vitest passed", () => {
    const whole = harness([{ status: 0, report: { testResults: files.map((file) => passedFile(file)) } }]);
    expect(runRetrying(part, ROOT, given, whole.io, new Set(), files)).toBe(0);
    expect(whole.out).toEqual([]);
    const short = harness([{ status: 0, report: { testResults: [passedFile()] } }]);
    expect(runRetrying(part, ROOT, given, short.io, new Set(), files)).toBe(1);
    expect(short.out.join("")).toContain("tests not run::Vitest was given 2 test files and its report lacks 1, so the part fails:%0Aapps/edge/src/b.test.ts");
    const none = harness([{ status: 0 }]);
    expect(runRetrying(part, ROOT, given, none.io, new Set(), files)).toBe(1);
  });

  it("fails with a file missing even when all that failed is known red, and still names what failed", () => {
    const h = harness([{ status: 1, report: { testResults: [failing("fires")] } }]);
    expect(runRetrying(part, ROOT, given, h.io, new Set(["apps/edge/src/alarm.test.ts::the alarm fires"]), files)).toBe(1);
    expect(h.calls).toHaveLength(1);
    expect(h.out.join("")).toContain("title=tests-failed::apps/edge/src/alarm.test.ts::the alarm fires");
  });
});

describe("the test-part command", () => {
  it("runs every part through the retry, and a balanced part through its shard's files", () => {
    const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
    expect(main).toMatch(/return runRetrying\(\s*run,\s*root,\s*args,\s*retry,[\s\S]*readKnownRed\(root, process\.env\.KNOWN_RED_BASE\)/);
    expect(main).toContain("run.balanced === true ? balancedFiles(root, run, affected?.files) : affected?.files");
    expect(main).toContain('case "flaky-scan":');
  });
});

describe("the quarantine a scan proposes", () => {
  const none = () => undefined;

  it("adds a test once, with its retry as the evidence the list reads", () => {
    const { add, left } = propose([], [flake, { ...flake, run: 4300 }], "2026-11-10", none);
    expect(left).toEqual([]);
    expect(add).toHaveLength(1);
    expect(add[0]?.evidence[0]).toMatchObject({ sha: SHA, red: { run: 4242, attempt: 1, try: 1 }, green: { run: 4242, attempt: 1, try: 2 } });
    expect(parseFlaky(withEntries([], add))).toHaveLength(1);
  });

  it("leaves out what the list holds, what the required jobs couldn't leave out by name, and what is in no project", () => {
    const held: Quarantined = { ...(propose([], [flake], "2026-11-09", none).add[0] as Quarantined) };
    expect(propose([held], [flake], "2026-11-10", none).add).toEqual([]);
    const shared = propose([], [flake], "2026-11-10", () => "its title is shared");
    expect(shared.add).toEqual([]);
    expect(shared.left[0]).toContain("shared");
    expect(propose([], [{ ...flake, file: "docs/x.test.ts" }], "2026-11-10", none).left[0]).toContain("no Vitest project");
  });

  it("writes the list so that it reads back, with short lists on one line as Biome keeps them", () => {
    const written = withEntries([], propose([], [flake], "2026-11-10", none).add);
    expect(written).toContain('"suite": ["the alarm"]');
    expect(parseFlaky(written)[0]?.test).toBe("fires once (at most)");
  });
});

describe("reading what the jobs recorded", () => {
  const response = (body: unknown) => ({ status: 200, json: async () => body });
  const annotated = (title: string, message: string) => ({ title, message });
  function api(extra: unknown[] = []) {
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(url);
      if (url.includes("/workflows/gate.yml/runs")) {
        return response({ workflow_runs: [{ head_sha: SHA }] });
      }
      if (url.includes("/check-runs?")) {
        return response({
          check_runs: [
            { id: 11, name: "tests (edge 3/8)", output: { annotations_count: 2 } },
            { id: 12, name: "tests (edge 4/8)", output: { annotations_count: 0 } },
            { id: 13, name: "static", output: { annotations_count: 3 } },
          ],
        });
      }
      return response([
        annotated(FLAKE_TITLE, JSON.stringify(flake)),
        annotated("something else", JSON.stringify(flake)),
        annotated(FLAKE_TITLE, "garbage"),
        ...extra,
      ]);
    }) as unknown as typeof fetch;
    return { api: { repository: "o/r", token: "t", baseUrl: "https://api.example.invalid", fetch: fetcher }, urls };
  }

  it("reads the annotations of the test jobs that carry one, and only the ones titled as flakes", async () => {
    const { api: github, urls } = api();
    expect(await collectFlakes(github, "2026-11-08")).toEqual([flake]);
    expect(urls.filter((url) => url.includes("/annotations"))).toEqual(["https://api.example.invalid/repos/o/r/check-runs/11/annotations?per_page=100"]);
  });

  it("writes the proposal into the list only with --write", async () => {
    const dir = mkdtempSync(join(tmpdir(), "scan-"));
    mkdirSync(join(dir, "tools/ci"), { recursive: true });
    mkdirSync(join(dir, "apps/edge/src"), { recursive: true });
    writeFileSync(join(dir, "tools/ci/flaky.json"), '{ "quarantined": [] }\n');
    writeFileSync(join(dir, "apps/edge/src/alarm.test.ts"), 'describe("the alarm", () => {\n  it("fires once (at most)", () => {});\n});\n');
    execFileSync("git", ["-C", dir, "init", "-q"]);
    execFileSync("git", ["-C", dir, "add", "-A"]);
    const { api: github } = api();
    const dry = await flakyScan(github, dir, { since: "2026-11-08", write: false, today: "2026-11-10" });
    expect(dry).toContain("1 to quarantine");
    expect(JSON.parse(readFileSync(join(dir, "tools/ci/flaky.json"), "utf8")).quarantined).toEqual([]);
    await flakyScan(github, dir, { since: "2026-11-08", write: true, today: "2026-11-10" });
    expect(parseFlaky(readFileSync(join(dir, "tools/ci/flaky.json"), "utf8"))).toHaveLength(1);
  });
});
