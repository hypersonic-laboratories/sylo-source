import { resolve } from "node:path";
import { describe, expect, it, test } from "vitest";
import { exitCodeProblems, FIXTURE_NAME, FIXTURE_SWITCH, filesToRun, type JsonReport } from "./test-exit-code.ts";

// The guard's fixture: it passes, except in the guard's own run, which tells it to fail and expects Vitest to exit non-zero.
test(FIXTURE_NAME, () => {
  expect(process.env[FIXTURE_SWITCH]).not.toBe("fail");
});

const fixture = resolve("tools/src/test-exit-code.test.ts");

function report(...files: { name: string; status: string; message?: string; failed?: string[]; passed?: string[] }[]): JsonReport {
  return {
    testResults: files.map(({ failed = [], passed = [], ...file }) => ({
      ...file,
      assertionResults: [...failed.map((fullName) => ({ fullName, status: "failed" })), ...passed.map((fullName) => ({ fullName, status: "passed" }))],
    })),
  };
}

const onlyTheFixtureFailed = report({ name: fixture, status: "failed", failed: [FIXTURE_NAME] }, { name: "apps/api/src/app.test.ts", status: "passed" });

describe("filesToRun", () => {
  it("takes the fixture and the first file of every other project", () => {
    const listed = [
      { file: resolve("packages/loop/src/a.test.ts"), projectName: "loop (node)" },
      { file: resolve("packages/loop/src/b.test.ts"), projectName: "loop (node)" },
      { file: resolve("tools/src/biome-rules.test.ts"), projectName: "tools (node)" },
      { file: fixture, projectName: "tools (node)" },
      { file: resolve("packages/loop/src/a.test.ts"), projectName: "edge (workerd)" },
      { file: resolve("apps/api/src/app.test.ts"), projectName: "api (node)" },
    ];
    expect(filesToRun(listed, fixture)).toEqual([fixture, resolve("packages/loop/src/a.test.ts"), resolve("apps/api/src/app.test.ts")]);
  });

  it("always takes the fixture", () => {
    expect(filesToRun([], fixture)).toEqual([fixture]);
  });
});

describe("exitCodeProblems", () => {
  it("passes a non-zero exit with only the fixture failed", () => {
    expect(exitCodeProblems(1, onlyTheFixtureFailed)).toEqual([]);
  });

  it("fails an exit status of 0 with the fixture failed", () => {
    expect(exitCodeProblems(0, onlyTheFixtureFailed)).toEqual(["Vitest exited 0 although a test failed: something in its process swallowed the exit code"]);
  });

  it("fails a run that was killed, or wrote no report", () => {
    expect(exitCodeProblems(null, onlyTheFixtureFailed)).toEqual(["Vitest was killed before it exited"]);
    expect(exitCodeProblems(1, undefined)).toHaveLength(1);
  });

  it("fails a run where the fixture didn't fail, so the exit code proves nothing", () => {
    expect(exitCodeProblems(1, report({ name: fixture, status: "passed", passed: [FIXTURE_NAME] }))).toHaveLength(1);
  });

  it("fails a run where something else failed too", () => {
    const anotherFileFailed = report(
      { name: fixture, status: "failed", failed: [FIXTURE_NAME] },
      { name: "apps/api/src/app.test.ts", status: "failed", message: "boom" },
    );
    const anotherTestFailed = report({ name: fixture, status: "failed", failed: [FIXTURE_NAME, "another test"] });
    expect(exitCodeProblems(1, anotherFileFailed)).toEqual([expect.stringContaining("apps/api/src/app.test.ts: boom")]);
    expect(exitCodeProblems(1, anotherTestFailed)).toEqual([expect.stringContaining("another test")]);
  });
});
