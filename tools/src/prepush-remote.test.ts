import { describe, expect, it } from "vitest";
// biome-ignore lint/correctness/useImportExtensions: the module is plain JavaScript run by the box's node 22, and its declarations are the .d.mts beside it
import { buildSpec, parseReport } from "./prepush-remote.mjs";

const REPORT = `+ tsc -b apps/edge
prepush: ok      typecheck (41s)
prepush: FAILED  tests (97s)
prepush: ok      crypto module (3s)

---- tests ----
FAIL apps/edge/src/a.test.ts
  expected 1 to be 2

prepush: FAILED (tests). Fix these before you push: CI would fail the same way.
`;

describe("the remote prepush report", () => {
  it("names each step with its status and seconds, and keeps the failure tail under its step", () => {
    const steps = parseReport(REPORT);
    expect([...steps.keys()]).toEqual(["typecheck", "tests", "crypto module"]);
    expect(steps.get("typecheck")).toEqual({ rc: 0, secs: 41, log: "" });
    expect(steps.get("tests")?.rc).toBe(1);
    expect(steps.get("tests")?.log).toContain("expected 1 to be 2");
    expect(steps.get("tests")?.log).not.toContain("Fix these");
  });

  it("finds no step in output that is not a prepush report", () => {
    expect(parseReport("pnpm: command not found\n").size).toBe(0);
  });
});

describe("the remote job", () => {
  it("is a cpu job pinned to the chosen box, which runs the heavy steps of the base in the slot's tree", () => {
    const spec = buildSpec({
      source: "/s",
      target: { host: "rtx3-wsl", heavy: 2, workers: 4 },
      slot: 2,
      base: "abc",
      steps: "typecheck,tests",
      full: true,
      wasabiBase: "w:b",
    });
    expect(spec).toMatchObject({ kind: "cpu", host: "rtx3-wsl", outputs: ["summary.json"] });
    expect(spec.argv).toEqual(
      expect.arrayContaining(["--slot", "2", "--host", "rtx3-wsl", "--heavy", "2", "--workers", "4", "--base", "abc", "--steps", "typecheck,tests", "--full"]),
    );
  });
});
