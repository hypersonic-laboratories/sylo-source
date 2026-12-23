import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runTests } from "../prepush-tests.ts";
import { affectedFiles, affectedIo } from "./affected.ts";
import { listTestFiles, vitestListing } from "./balance.ts";
import { type RetryIo, retryIo, runRetrying } from "./flaky.ts";
import { runPart } from "./main.ts";
import { type PartRun, runVitest } from "./tests.ts";

// What a pull request runs, with the repository's own Vitest over a small repository: its real listing, its real run and its real report. A made-up listing
// line is how a selection that matched no file stayed green.

const MODULES = fileURLToPath(new URL("../../../node_modules", import.meta.url));
const CALL = "packages/call/src/a.test.ts";
const OTHER = "packages/call/src/other.test.ts";
const SWITCHED = "packages/call/src/switched.test.ts";
const GUARD = "packages/cli/src/a.guard.test.ts";
const CHECK = "tools/src/check.test.ts";

let root = "";
const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const git = (args: readonly string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, encoding: "utf8" });
const commit = (files: Readonly<Record<string, string>>): void => {
  for (const [path, text] of Object.entries(files)) {
    put(path, text);
  }
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "change"]);
};
const testOf = (body: string): string => `import { expect, it } from "vitest";\n${body}\n`;
const project = (name: string, extra = ""): string => `export default { test: { name: ${JSON.stringify(name)}, include: ["src/**/*.test.ts"]${extra} } };\n`;

/** A part's run with nothing written to this job: its annotations would read as this job's own failures. */
function quiet(): { io: RetryIo; said: string[] } {
  const said: string[] = [];
  const vitest = retryIo((given, env) => runVitest(root, given, { env, capture: true }).status ?? 1);
  return { io: { ...vitest, write: (text) => said.push(text), summarize: () => undefined }, said };
}

const lane: PartRun = { name: "tests", projects: ["packages/call", "packages/cli", "tools"], exitCode: false, lint: true, affected: true };

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "selection-run-")));
  symlinkSync(MODULES, join(root, "node_modules"), "dir");
  git(["init", "-q"]);
  commit({
    ".gitignore": "node_modules\n",
    "package.json": '{ "name": "fixture", "type": "module" }\n',
    "vitest.config.ts": 'export default { test: { projects: ["packages/call", "packages/cli", "tools"] } };\n',
    "packages/call/vitest.config.ts": project("call (node)", ', exclude: process.env.FIXTURE_SWITCH === "on" ? [] : ["src/switched.test.ts"]'),
    "packages/call/src/a.ts": "export const a = 1;\n",
    [CALL]: testOf('import { a } from "./a.ts";\nit("is one", () => expect(a).toBe(1));'),
    [OTHER]: testOf('it("stands alone", () => expect(1).toBe(1));'),
    [SWITCHED]: testOf('it("runs only when switched on", () => expect(1).toBe(1));'),
    "packages/cli/vitest.config.ts": project("cli (node)"),
    [GUARD]: testOf(
      'import { readFileSync } from "node:fs";\nit("pins text", () => expect(readFileSync(new URL("../../call/src/a.ts", import.meta.url), "utf8")).toMatch(/^export const a = /));',
    ),
    "tools/vitest.config.ts": project("tools (node)"),
    [CHECK]: testOf('it("always runs", () => expect(1).toBe(1));'),
    "tools/ci/flaky.json": '{ "quarantined": [] }\n',
    "tools/ci/known-red.json": '{ "known": [] }\n',
    "tools/ci/timings.json": `{ "tests": { "${CHECK}": 2000 } }\n`,
  });
  commit({ "packages/call/src/a.ts": "export const a = 2;\n" });
  // The run under test is a pull request's own; this job's base for the known-red list is no commit of the small repository.
  vi.stubEnv("KNOWN_RED_BASE", "");
  vi.stubEnv("KNOWN_RED_BATCH", "");
  vi.stubEnv("FIXTURE_SWITCH", "");
  vi.stubEnv("GITHUB_ACTIONS", "");
  vi.stubEnv("GITHUB_REF", "refs/pull/1/merge");
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("the tests a change relates to, by Vitest's own listing", () => {
  it("are paths from the repository's root, which is what a run takes as filters", () => {
    expect(vitestListing(root, lane.projects, { changedSince: "HEAD^1" }).files).toEqual([CALL]);
    expect(affectedFiles(lane.projects, "HEAD^1", affectedIo(root, git))?.files).toEqual([CALL, GUARD, CHECK]);
  });

  it("run, so a change that breaks its test fails the part", () => {
    const { io, said } = quiet();
    expect(runPart(root, lane, { git, retry: io })).toBe(1);
    expect(said.join("")).toContain(`::warning title=tests-failed::${CALL}`);
    // Each shard of a wider affected run takes its own files of the same selection: the broken one fails its shard and no other.
    const shards = ["1/2", "2/2"].map((shard) => runPart(root, { ...lane, name: `tests ${shard}`, shard, balanced: true }, { git, retry: quiet().io }));
    expect(shards.sort()).toEqual([0, 1]);
    // With more static steps than tests the first shard gets no file: it passes, and the other runs them all.
    const [first, second] = ["1/2", "2/2"].map((shard) => {
      const log = quiet();
      return {
        status: runPart(root, { ...lane, name: `tests ${shard}`, shard, balanced: true, firstHolds: 1_000_000 }, { git, retry: log.io }),
        said: log.said.join(""),
      };
    });
    expect(first).toMatchObject({ status: 0, said: expect.stringContaining("the first shard has its static steps instead") });
    expect(second).toMatchObject({ status: 1, said: expect.stringContaining("and 3 files") });
    // Eleven starts of Vitest, two seconds on a free machine.
  }, 120_000);

  it("fail a shard that can't be told them, where one whole job falls back to every test of the projects", () => {
    // The first commit has no parent to compare with. Vitest itself says nothing of that: it lists no file and exits 0.
    const tip = git(["rev-parse", "HEAD"]).trim();
    git(["checkout", "-q", git(["rev-list", "--max-parents=0", "HEAD"]).trim()]);
    try {
      expect(vitestListing(root, lane.projects, { changedSince: "HEAD^1" })).toMatchObject({ run: { status: 0 }, files: [] });
      const shard = quiet();
      expect(runPart(root, { ...lane, name: "tests 2/2", shard: "2/2", balanced: true }, { git, retry: shard.io })).toBe(1);
      expect(shard.said.join("")).toContain("git can't read HEAD^1");
      expect(shard.said.join("")).toContain("tests 2/2: the change could not be related to tests, so this shard can't tell which files are its own");
      expect(shard.said.join("")).not.toContain("vitest run");
      const whole = quiet();
      expect(runPart(root, lane, { git, retry: whole.io })).toBe(0);
      expect(whole.said.join("")).toContain("so every test of the projects runs");
    } finally {
      git(["checkout", "-q", tip]);
    }
  }, 120_000);
});

describe("a run given a file Vitest's report lacks", () => {
  it("fails, though Vitest itself passes on the files it did match", () => {
    const args = ["run", "--project", "tools (node)", `[call (node)] ${CALL}`, CHECK];
    const { io, said } = quiet();
    expect(runRetrying(lane, root, args, io, new Set(), [CHECK])).toBe(0);
    expect(said).toEqual([]);
    expect(runRetrying(lane, root, args, io, new Set(), [`[call (node)] ${CALL}`, CHECK])).toBe(1);
    expect(said.join("")).toContain("::warning title=tests not run::Vitest was given 2 test files and its report lacks 1");
    expect(said.join("")).toContain(CALL);
  });
});

const picked = { projects: ["packages/call"], wasm: false, crates: [], why: [] };

describe("a known red in prepush, which is dev-gate's test run too", () => {
  const List = "tools/ci/known-red.json";

  it("passes dev's own check by the list dev holds, and never a branch by a list its base lacks", () => {
    const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    put(List, JSON.stringify({ known: [`${CALL}::is one`] }));
    try {
      const branch = quiet();
      expect(runTests(root, picked, ["packages/call/src/a.ts"], "HEAD^1", branch.io)).toBe(1);
      expect(branch.said.join("")).toContain("title=test failed twice");
      vi.stubEnv("GITHUB_REF", "refs/heads/dev");
      const dev = quiet();
      expect(runTests(root, picked, ["packages/call/src/a.ts"], "HEAD^1", dev.io)).toBe(0);
      expect(dev.said.join("")).toContain("title=known-red::1 known-red failed");
    } finally {
      vi.stubEnv("GITHUB_REF", "refs/pull/1/merge");
      git(["checkout", "-q", "--", List]);
      log.mockRestore();
    }
  }, 120_000);
});

describe("a file its project's config leaves out of this run", () => {
  it("is in the listing only under the environment that runs it", () => {
    expect(listTestFiles(root, ["packages/call"])).not.toContain(SWITCHED);
    expect(listTestFiles(root, ["packages/call"], { ...process.env, FIXTURE_SWITCH: "on" })).toContain(SWITCHED);
  });

  it("alone is nothing to test in prepush, said in its log, and beside others leaves them to run", () => {
    const said: string[] = [];
    const log = vi.spyOn(process.stdout, "write").mockImplementation((text) => said.push(String(text)) > 0);
    try {
      expect(runTests(root, picked, [SWITCHED], "HEAD^1")).toBe(0);
      expect(said.join("")).toContain(`Left out of this run by the projects' configs: ${SWITCHED}`);
      expect(said.join("")).toContain("Nothing to test");
      expect(runTests(root, picked, [SWITCHED, OTHER], "HEAD^1")).toBe(0);
      expect(said.filter((text) => text.includes("Nothing to test"))).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  });
});
