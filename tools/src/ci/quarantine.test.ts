import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { partArgs } from "./main.ts";
import {
  FLAKY_PATH,
  fullName,
  parseFlaky,
  parseQuarantineRun,
  projectOf,
  quarantineArgs,
  quarantineRuns,
  readFlaky,
  requiredArgs,
  runCounting,
  runQuarantine,
} from "./quarantine.ts";
import { readWorkspace, selectTests, vitestEntry } from "./tests.ts";

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
// biome-ignore lint/security/noSecrets: a commit id, which only looks random to the check.
const SHA = "f80813548746a5b7aa00f3e7a7d1bd030e89068d";

const evidence = {
  sha: SHA,
  red: { run: 41621583790, attempt: 1 },
  green: { run: 41621583790, attempt: 2 },
  failure: "Test timed out in 20000ms.",
  note: "ci run 41621583790, job tests (app 2/2)",
};
const entry = {
  file: "apps/app/src/core/home/channel.test.ts",
  suite: ["records through the channel"],
  test: "reads and writes (a) record",
  added: "2026-11-06",
  evidence: [evidence],
};
const listing = (...entries: unknown[]): string => JSON.stringify({ quarantined: entries });

describe("the quarantine list", () => {
  it("is read strictly: a test with no evidence of a red and a green attempt of one commit is refused", () => {
    expect(parseFlaky(listing(entry))).toHaveLength(1);
    expect(parseFlaky(listing())).toEqual([]);
    expect(() => parseFlaky(listing({ ...entry, evidence: [] }))).toThrow(/no evidence/);
    expect(() => parseFlaky(listing({ ...entry, evidence: undefined }))).toThrow(/no evidence/);
    expect(() => parseFlaky(listing({ ...entry, evidence: [{ ...evidence, note: "  " }] }))).toThrow(/a note/);
    expect(() => parseFlaky(listing({ ...entry, evidence: [{ ...evidence, failure: "" }] }))).toThrow(/failure/);
    expect(() => parseFlaky(listing({ ...entry, evidence: [{ ...evidence, sha: "f808135" }] }))).toThrow(/full id/);
    expect(() => parseFlaky(listing({ ...entry, evidence: [{ ...evidence, green: { run: 41621583790, attempt: 0 } }] }))).toThrow(/green/);
    expect(() => parseFlaky(listing({ ...entry, evidence: [{ ...evidence, green: evidence.red }] }))).toThrow(/same attempt/);
    expect(() => parseFlaky(listing({ ...entry, added: "yesterday" }))).toThrow(/day/);
    expect(() => parseFlaky(listing({ ...entry, file: "docs/nowhere.test.ts" }))).toThrow(/no Vitest project/);
    expect(() => parseFlaky(listing(entry, entry))).toThrow(/repeats/);
    expect(() => parseFlaky("{}")).toThrow(/quarantined/);
    expect(() => parseFlaky("not json")).toThrow();
  });

  it("takes a red and a green try of one job's attempt as evidence, but not the same try twice", () => {
    const inJob = { ...evidence, red: { run: 41621583790, attempt: 1, try: 1 }, green: { run: 41621583790, attempt: 1, try: 2 } };
    expect(parseFlaky(listing({ ...entry, evidence: [inJob] }))[0]?.evidence[0]?.green).toEqual({ run: 41621583790, attempt: 1, try: 2 });
    expect(() => parseFlaky(listing({ ...entry, evidence: [{ ...inJob, green: inJob.red }] }))).toThrow(/same attempt/);
    expect(() => parseFlaky(listing({ ...entry, evidence: [{ ...inJob, green: { ...inJob.green, try: 0 } }] }))).toThrow(/try/);
    // Without a try, two tries of one attempt prove nothing, as before.
    expect(() =>
      parseFlaky(listing({ ...entry, evidence: [{ ...evidence, green: { run: 41621583790, attempt: 1 }, red: { run: 41621583790, attempt: 1 } }] })),
    ).toThrow(/same attempt/);
  });

  it("holds only tests that exist, once, and each with evidence", () => {
    const flaky = readFlaky(ROOT);
    const tests = execFileSync("git", ["-C", ROOT, "ls-files", "*.test.ts", "*.test.tsx"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .split("\n")
      .filter((line) => line !== "");
    const titles = (path: string): string[] =>
      [...readFileSync(join(ROOT, path), "utf8").matchAll(/\b(?:it|test|describe)(?:\.\w+)*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g)].map(([, , title = ""]) =>
        title.replace(/\\(["'`])/g, "$1"),
      );
    for (const one of flaky) {
      const where = `${one.file}: ${fullName(one)}`;
      expect(one.evidence.length, where).toBeGreaterThan(0);
      expect(tests, where).toContain(one.file);
      expect(titles(one.file), where).toEqual(expect.arrayContaining([...one.suite, one.test]));
      // The required jobs leave a test out by its full name alone, so no other test of the repository may share it.
      const sharing = tests.filter((path) => path !== one.file && titles(path).includes(one.test));
      expect(sharing, `${where} shares its title with another file`).toEqual([]);
    }
  }, 30_000);

  it("names a file in a project, the deepest one that holds it", () => {
    expect(projectOf("apps/app/src/a.test.ts")).toBe("apps/app");
    expect(projectOf("tools/chat/src/a.test.ts")).toBe("tools/chat");
    expect(projectOf("tools/src/a.test.ts")).toBe("tools");
  });
});

describe("what the required jobs and the quarantine job run", () => {
  const [one] = parseFlaky(listing(entry));
  const flaky = one === undefined ? [] : [one];

  it("leaves the quarantined test out of the required job of its project and out of no other", () => {
    expect(requiredArgs(flaky, ["apps/app"])).toEqual(["-t", expect.stringMatching(/^\^\(\?!/)]);
    expect(requiredArgs(flaky, ["apps/edge", "tools"])).toEqual([]);
    expect(requiredArgs([], ["apps/app"])).toEqual([]);
  });

  it("selects the quarantine job's tests for the projects a change selected, and none for others", () => {
    const [run] = quarantineRuns(flaky, ["apps/app", "tools"]);
    expect(run).toMatchObject({ name: "quarantine", projects: ["apps/app"], files: [entry.file] });
    expect(quarantineRuns(flaky, ["apps/edge"])).toEqual([]);
    expect(quarantineArgs(parseQuarantineRun(JSON.stringify(run)))).toEqual([
      "run",
      "--project",
      "app (node)",
      entry.file,
      "-t",
      expect.stringMatching(/^\^\(\?:records through the channel reads and writes \\\(a\\\) record\)\$$/),
    ]);
  });

  // The patterns go to Vitest as they are; this proves them against the Vitest this repository runs, on a file of two tests.
  it("picks the quarantined test alone, and the required run leaves exactly it out", async () => {
    const [fixture] = parseFlaky(
      listing({
        ...entry,
        file: "tools/src/ci/fixtures/quarantine.fixture.test.ts",
        suite: ["a fixture (with [brackets] and a dot.)"],
        test: "is the quarantined one, with 'quotes', (parens) and a $ sign",
      }),
    );
    const only = quarantineRuns(fixture === undefined ? [] : [fixture], ["tools"])[0];
    const required = requiredArgs(fixture === undefined ? [] : [fixture], ["tools"]);
    // Both runs at once: each loads every project's config, which takes ten seconds.
    const counts = async (args: readonly string[]): Promise<{ passed: number; skipped: number }> => {
      const { stdout } = await execFileAsync(process.execPath, [vitestEntry(ROOT), ...args, "--reporter=json"], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
      const report = JSON.parse(stdout.slice(stdout.indexOf("{"))) as { numPassedTests: number; numPendingTests: number };
      return { passed: report.numPassedTests, skipped: report.numPendingTests };
    };
    const [quarantined, stays] = await Promise.all([
      counts(quarantineArgs(parseQuarantineRun(JSON.stringify(only)))),
      counts(["run", "--project", "tools (node)", "tools/src/ci/fixtures/quarantine.fixture.test.ts", ...required]),
    ]);
    expect(quarantined).toEqual({ passed: 1, skipped: 1 });
    expect(stays).toEqual({ passed: 1, skipped: 1 });
  }, 60_000);
});

describe("the parts' runs, from the checked-in list", () => {
  // The list may be empty: what it holds is checked against the part's run, and the pattern itself against fixtures above.
  it("leave the quarantined tests out of their project's part and change no other part's run", () => {
    const listed = readFlaky(ROOT);
    const app = partArgs(ROOT, { name: "app 1/2", projects: ["apps/app"], shard: "1/2", exitCode: false, lint: false });
    expect(app.slice(0, 4)).toEqual(["run", "--project", "app (node)", "--shard=1/2"]);
    expect(app.slice(4)).toEqual(requiredArgs(listed, ["apps/app"]));
    for (const left of listed.filter((quarantined) => projectOf(quarantined.file) === "apps/app")) {
      expect(new RegExp(app.at(-1) ?? "").test(fullName(left))).toBe(false);
      expect(new RegExp(app.at(-1) ?? "").test(`${fullName(left)} and more`)).toBe(true);
    }
    const api = partArgs(ROOT, { name: "api", projects: ["apps/api"], exitCode: false, lint: false });
    expect(api).toEqual(["run", "--project", "api (node)", ...requiredArgs(listed, ["apps/api"])]);
  });
});

describe("the quarantine job's count", () => {
  it("fails a run that passed no test, as when the pattern names a test that is gone", () => {
    let log = "";
    const args = ["run", "--project", "tools (node)", "tools/src/ci/fixtures/quarantine.fixture.test.ts", "-t"];
    const gone = runCounting(ROOT, [...args, "^(?:a test that was renamed)$"], (text) => {
      log += text;
    });
    expect(gone).toBe(1);
    expect(log).toContain("::warning title=quarantine matched no test::");
    expect(runCounting(ROOT, [...args, "^(?:a fixture \\(with \\[brackets\\] and a dot\\.\\) is the one that stays)$"], () => undefined)).toBe(0);
  }, 120_000);
});

describe("the quarantine job's retry", () => {
  const [run] = quarantineRuns(parseFlaky(listing(entry)), ["apps/app"]);
  const attempts = (...statuses: number[]): { status: number; log: string; ran: number } => {
    const given = [...statuses];
    let log = "";
    let ran = 0;
    const status = runQuarantine(
      ROOT,
      parseQuarantineRun(JSON.stringify(run)),
      (text) => {
        log += text;
      },
      () => {
        ran++;
        return given.shift() ?? 0;
      },
    );
    return { status, log, ran };
  };

  it("passes at once without a retry", () => {
    expect(attempts(0)).toMatchObject({ status: 0, ran: 1 });
  });

  it("retries a failure once, logs the failed attempt, and says the test flaked when the retry passes", () => {
    const result = attempts(1, 0);
    expect(result).toMatchObject({ status: 0, ran: 2 });
    expect(result.log).toContain("attempt 1 of 2");
    expect(result.log).toContain("::warning title=quarantine attempt 1 failed::");
    expect(result.log).toContain("Retrying once.");
    expect(result.log).toContain("::warning title=quarantined test flaked::");
    expect(result.log).toContain("attempt 2 of 2");
  });

  it("retries once and no more, and fails the step when the retry fails too", () => {
    const result = attempts(1, 1, 0);
    expect(result).toMatchObject({ status: 1, ran: 2 });
    expect(result.log).toContain("::warning title=quarantined test failed twice::");
  });
});

describe("the list's place in the repository", () => {
  it("is tools/ci/flaky.json, which a change to runs the repository's checks", () => {
    expect(FLAKY_PATH).toBe("tools/ci/flaky.json");
    expect(selectTests([FLAKY_PATH], readWorkspace(ROOT)).projects).toEqual(["tools"]);
  });
});
