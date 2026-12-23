import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { balance, formatTimings, inThisRun, loads, parseShard, parseTimings, readTimings, shardFiles, TIMINGS_PATH, timingsFromLogs } from "./balance.ts";
import { PARTS, PROJECTS } from "./tests.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const table = readTimings(ROOT);
const hashShard = (file: string, count: number): number => createHash("sha1").update(file).digest().readUInt32BE(0) % count;

describe("balance", () => {
  const seconds = { "a.test.ts": 90, "b.test.ts": 50, "c.test.ts": 40, "d.test.ts": 30, "e.test.ts": 20, "f.test.ts": 10 };
  const files = Object.keys(seconds);

  it("puts every file in exactly one shard", () => {
    const shards = balance(files, seconds, 3);
    expect(shards.flat().sort()).toEqual([...files].sort());
    expect(new Set(shards.flat()).size).toBe(files.length);
  });

  it("gives the same shards for the same files in any order, so each job finds its own without the others", () => {
    expect(balance([...files].reverse(), seconds, 3)).toEqual(balance(files, seconds, 3));
    expect(shardFiles(files, seconds, "2/3")).toEqual(balance(files, seconds, 3)[1]);
  });

  it("keeps the heaviest shard within the heaviest file of the lightest", () => {
    const l = loads(balance(files, seconds, 3), seconds);
    expect(Math.max(...l) - Math.min(...l)).toBeLessThanOrEqual(Math.max(...Object.values(seconds)));
    expect(l).toEqual([90, 80, 70]);
  });

  it("gives the first shard fewer tests by what else its job does, and every file still to exactly one", () => {
    const shards = balance(files, seconds, 2, 60);
    expect(loads(shards, seconds)).toEqual([90, 150]);
    expect(shards.flat().sort()).toEqual([...files].sort());
    expect(["1/2", "2/2"].map((shard) => shardFiles(files, seconds, shard, 60))).toEqual(shards);
  });

  it("weighs a file the table lacks as the table's median, so a new test still lands somewhere", () => {
    const shards = balance([...files, "new.test.ts"], seconds, 2);
    expect(shards.flat()).toContain("new.test.ts");
  });

  it("refuses a file that is part of another's path, which Vitest's filter would run in two shards", () => {
    expect(() => shardFiles(["src/x.test.ts", "src/x.test.tsx"], {}, "1/2")).toThrow(/part of/);
  });

  it("reads a shard as Vitest writes it", () => {
    expect(parseShard("3/8")).toEqual({ index: 3, count: 8 });
    expect(() => parseShard("9/8")).toThrow();
    expect(() => parseShard("0/8")).toThrow();
  });
});

describe("a selection held to what Vitest runs here", () => {
  const onDisk = (path: string) => path !== "[app (node)] src/a.test.ts";

  it("keeps the listed files and names the ones on disk that the run leaves out", () => {
    expect(inThisRun(["src/a.test.ts", "src/off.test.ts"], ["src/a.test.ts", "src/b.test.ts"], onDisk)).toEqual({
      files: ["src/a.test.ts"],
      leftOut: ["src/off.test.ts"],
    });
  });

  it("throws on a name that is no file, which is a garbled selection and never an empty one", () => {
    expect(() => inThisRun(["[app (node)] src/a.test.ts"], ["src/a.test.ts"], onDisk)).toThrow("names what is no test file: [app (node)] src/a.test.ts");
  });
});

describe("the checked-in timings", () => {
  // The gate runs every project in one process, so no part is balanced now; the table stays for a split into shards (timings-update refreshes it).
  it("hold only the sections a balanced part could take, with seconds above zero", () => {
    expect(Object.keys(table).sort()).toEqual(["tests"]);
    expect(() => parseTimings('{"edge":{"a.test.ts":0}}')).toThrow(/above zero/);
    expect(formatTimings(table)).toBe(readFileSync(join(ROOT, TIMINGS_PATH), "utf8"));
  });

  it("cover most of the repository's test files, so a refresh isn't forgotten (timings-update, docs/ops/ci.md)", () => {
    const tracked = execFileSync("git", ["-C", ROOT, "ls-files", "*.test.ts", "*.test.tsx"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n");
    for (const part of PARTS.filter((one) => one.balanced)) {
      const dirs = part.projects.filter((project) => project in PROJECTS);
      const mine = tracked.filter((file) => dirs.some((dir) => file.startsWith(`${dir}/`)));
      const known = mine.filter((file) => file in (table[part.name] ?? {}));
      expect(known.length / mine.length, part.name).toBeGreaterThan(0.4);
    }
  });

  it("balance the edge's files into eight shards of near-equal seconds where the hash split left one 3 times another", () => {
    const seconds = table.tests ?? {};
    const files = Object.keys(seconds).filter((file) => file.startsWith("apps/edge/"));
    const spread = (shards: readonly (readonly string[])[]) => {
      const l = loads(shards, seconds);
      return Math.max(...l) / Math.min(...l);
    };
    const hashed = Array.from({ length: 8 }, (_, at) => files.filter((file) => hashShard(file, 8) === at));
    expect(spread(balance(files, seconds, 8))).toBeLessThan(1.02);
    expect(spread(hashed)).toBeGreaterThan(1.3);
  });

  it("balance every file into three shards of near-equal seconds", () => {
    const seconds = table.tests ?? {};
    const l = loads(balance(Object.keys(seconds), seconds, 3), seconds);
    expect(Math.max(...l) / Math.min(...l)).toBeLessThan(1.02);
  });
});

describe("timingsFromLogs", () => {
  it("reads a file's seconds from the default reporter's line, from its project's folder, keeping the largest of repeated lines", () => {
    const log = [
      "2026-11-10T15:42:33.0Z \u001b[32m ✓ \u001b[39m edge (workerd)  src/x.test.ts (12 tests) 1.2s",
      "2026-11-10T15:42:34.0Z  ✓  edge (workerd)  ../../packages/loop/src/y.test.ts (3 tests) 40ms",
      "2026-11-10T15:42:35.0Z  ✓  tools (node)  src/ci/z.test.ts (3 tests | 1 skipped) 2500ms",
      "2026-11-10T15:42:36.0Z  ✓  edge (workerd)  src/x.test.ts (12 tests) 900ms",
      "2026-11-10T15:42:37.0Z  ❯  unknown (node)  src/q.test.ts (1 test) 5s",
      "something else",
    ].join("\n");
    expect(timingsFromLogs([log])).toEqual({ "apps/edge/src/x.test.ts": 1.2, "packages/loop/src/y.test.ts": 0.04, "tools/src/ci/z.test.ts": 2.5 });
  });
});
