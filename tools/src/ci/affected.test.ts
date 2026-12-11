import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type AffectedIo, affectedFiles, FAILURE_TAIL, listingFailure } from "./affected.ts";
import { CAPTURE_LIMIT, runVitest } from "./tests.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const io = (over: Partial<AffectedIo> = {}): AffectedIo => ({
  related: () => ["packages/loop/src/a.test.ts"],
  all: () => ["tools/src/x.test.ts", "tools/src/y.test.ts"],
  changed: () => ["packages/loop/src/a.ts"],
  exists: () => true,
  ...over,
});

describe("an affected run's files", () => {
  it("is the related tests, the guard set for a change under the loop, and every test of the repository's checks", () => {
    const found = affectedFiles(["packages/loop", "tools"], "HEAD^1", io());
    expect(found?.files).toContain("packages/loop/src/a.test.ts");
    expect(found?.files).toContain("packages/loop/src/keep.test.ts");
    expect(found?.files).toContain("tools/src/x.test.ts");
    // A guard test of a project the run does not hold is left out.
    expect(found?.files).not.toContain("apps/edge/src/one-note-every-writer.test.ts");
  });

  it("asks Vitest about the projects but the repository's checks, which it runs whole", () => {
    const asked: string[][] = [];
    affectedFiles(
      ["packages/loop", "tools"],
      "HEAD^1",
      io({
        related: (projects) => {
          asked.push([...projects]);
          return [];
        },
      }),
    );
    expect(asked).toEqual([["packages/loop"]]);
  });

  it("adds no guard test for a change outside the loop and the edge", () => {
    const found = affectedFiles(["apps/edge", "tools"], "HEAD^1", io({ related: () => [], changed: () => ["apps/app/src/a.ts"] }));
    expect(found?.files).toEqual(["tools/src/x.test.ts", "tools/src/y.test.ts"]);
  });

  it("is undefined when Vitest can't relate the change, so the whole projects run", () => {
    expect(affectedFiles(["packages/loop", "tools"], "HEAD^1", io({ related: () => undefined }))).toBeUndefined();
  });

  it("lists each file once", () => {
    const found = affectedFiles(
      ["apps/edge", "tools"],
      "HEAD^1",
      io({ related: () => ["apps/edge/src/loop-mode-route.test.ts"], changed: () => ["apps/edge/src/z.ts"] }),
    );
    expect(found?.files.filter((file) => file === "apps/edge/src/loop-mode-route.test.ts")).toHaveLength(1);
  });
});

// The fallback (every test of the projects) is right, but it turns a job of minutes into one of most of an hour: its log must say why the listing failed.
describe("why the listing of related tests failed", () => {
  const ran = { status: 0, stdout: "", stderr: "" };

  it("says nothing when the listing answered, whatever it wrote to stderr", () => {
    expect(listingFailure({ ...ran, stderr: "a warning\n" })).toBeUndefined();
    expect(listingFailure({ ...ran, signal: null })).toBeUndefined();
  });

  it("names the exit status and shows the end of stderr", () => {
    const stderr = Array.from({ length: FAILURE_TAIL + 5 }, (_, at) => `line ${at + 1}`).join("\n");
    const said = listingFailure({ ...ran, status: 1, signal: null, stderr: `${stderr}\n\n` }) ?? "";
    expect(said).toContain("exit status 1");
    expect(said).not.toContain("signal");
    expect(said).toContain(`The last ${FAILURE_TAIL} of ${FAILURE_TAIL + 5} lines it wrote to stderr:\nline 6\n`);
    expect(said.endsWith(`line ${FAILURE_TAIL + 5}`)).toBe(true);
    expect(said).not.toContain("line 5\n");
  });

  it("names the signal of a killed listing and the error of one that outgrew its buffer or never started", () => {
    const killed = listingFailure({ ...ran, status: null, signal: "SIGKILL" }) ?? "";
    expect(killed).toContain("no exit status, signal SIGKILL");
    expect(killed).toContain("It wrote nothing to stderr.");
    const outgrown = Object.assign(new Error("spawnSync node ENOBUFS"), { code: "ENOBUFS" });
    expect(listingFailure({ ...ran, status: null, signal: "SIGTERM", error: outgrown })).toContain(
      "no exit status, signal SIGTERM, error ENOBUFS: spawnSync node ENOBUFS",
    );
    expect(listingFailure({ ...ran, status: null, signal: null, error: new Error("spawn failed") })).toContain("no exit status, error Error: spawn failed");
  });

  it("captures far more than Node's default megabyte, which a listing of every test file comes near", () => {
    expect(CAPTURE_LIMIT).toBeGreaterThanOrEqual(64 * 1024 * 1024);
    // A real captured run comes back whole, with how it ended beside what it wrote.
    const version = runVitest(ROOT, ["--version"], { capture: true });
    expect(version).toMatchObject({ status: 0, signal: null });
    expect(version.error).toBeUndefined();
    expect(version.stdout).toMatch(/vitest/i);
  });
});
