import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUDGET_FILE,
  type Budget,
  bytesBySource,
  MIN_BUNDLE_BYTES,
  measure,
  ownerOf,
  PLATFORMS,
  readBudget,
  SHIPPED_ENV,
  topOwners,
  verdict,
} from "./bundle-budget.ts";

let dist = "";
afterEach(() => {
  if (dist !== "") {
    rmSync(dist, { recursive: true, force: true });
    dist = "";
  }
});

function exported(files: Record<string, number | string>): string {
  dist = mkdtempSync(join(tmpdir(), "bundle-budget-"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dist, name, ".."), { recursive: true });
    writeFileSync(join(dist, name), typeof content === "number" ? Buffer.alloc(content) : content);
  }
  return dist;
}

const budget: Budget = { hbcBytes: 2_000_000, measuredBytes: 1_940_000, measuredOn: `test, ${SHIPPED_ENV}`, note: "" };
const bundle = (platform: string, bytes: number) => ({ platform, file: `${platform}.hbc`, bytes });

describe("the bundle budget", () => {
  it("is the measured size plus a small margin, set from an export made with the update job's environment", () => {
    const real = readBudget(BUDGET_FILE);
    expect(real.hbcBytes).toBeGreaterThan(real.measuredBytes);
    expect(real.hbcBytes / real.measuredBytes).toBeLessThan(1.05);
    // staging's bundle holds Hub, computer use, homes and more: an export without EXPO_PUBLIC_SYLO_ENV is about 20 MB, what ships about 26
    expect(real.measuredBytes).toBeGreaterThan(24_000_000);
    expect(real.measuredOn).toContain("SYLO_APP_PROFILE=staging");
    expect(real.measuredOn).toContain("EXPO_PUBLIC_SYLO_ENV=staging");
  });

  it("refuses a budget whose measurement doesn't say it was made with the update job's environment, so an export without it can't stand for the shipped bundle", () => {
    const root = exported({
      "no-env.json": JSON.stringify({
        hbcBytes: 22_300_000,
        measuredBytes: 20_349_028,
        measuredOn: "android, `expo export --platform android`, no environment set",
        note: "",
      }),
      "half-env.json": JSON.stringify({ hbcBytes: 1, measuredBytes: 1, measuredOn: "EXPO_PUBLIC_SYLO_ENV=staging alone", note: "" }),
    });
    expect(() => readBudget(join(root, "no-env.json"))).toThrow(/SYLO_APP_PROFILE=staging, EXPO_PUBLIC_SYLO_ENV=staging/);
    expect(() => readBudget(join(root, "half-env.json"))).toThrow(/SYLO_APP_PROFILE=staging/);
  });

  it("measures each platform's Hermes bundle in an export", () => {
    const root = exported({
      "_expo/static/js/android/index-a.hbc": 700,
      "_expo/static/js/android/index-a.hbc.map": 5000,
      "_expo/static/js/ios/main-b.hbc": 800,
      "assets/font.ttf": 9000,
    });
    expect(measure(root).map((one) => [one.platform, one.bytes])).toEqual([
      ["android", 700],
      ["ios", 800],
    ]);
  });

  it("passes the bundles within the budget, saying how much is spare", () => {
    const { ok, lines } = verdict([bundle("android", 1_960_000), bundle("ios", 1_900_000)], budget);
    expect(ok).toBe(true);
    expect(lines[0]?.text).toContain("within its budget");
  });

  it("fails a bundle over it, with a message that says what to do and names the budget file it was held to", () => {
    const measured = [bundle("android", 2_500_000), bundle("ios", 1_900_000)];
    const { ok, lines } = verdict(measured, budget);
    expect(ok).toBe(false);
    const over = lines.filter((line) => line.over);
    expect(over).toHaveLength(1);
    expect(over[0]?.text).toMatch(/android bundle is 2\.50 MB, 0\.50 MB over its budget of 2\.00 MB \(tools\/bundle-budget\.json\)/);
    expect(over[0]?.text).toContain("Every update downloads the whole bundle");
    expect(over[0]?.text).toContain("bundle-budget.ts top");
    expect(over[0]?.text).toContain("raise hbcBytes");
    expect(over[0]?.text).toContain(SHIPPED_ENV);
    expect(verdict(measured, budget, PLATFORMS, "/tmp/other-budget.json").lines[0]?.text).toContain("(/tmp/other-budget.json)");
  });

  it("fails when there is no bundle to measure, rather than passing on nothing", () => {
    const { ok, lines } = verdict(measure(exported({ "assets/font.ttf": 10 })), budget);
    expect(ok).toBe(false);
    expect(lines.map((line) => line.text).join("\n")).toMatch(/No Hermes bundle \(\.hbc\) for android[\s\S]*for ios/);
  });

  it("fails when an expected platform's bundle is missing, even if the other is within the budget", () => {
    const only = [bundle("ios", 1_900_000)];
    const { ok, lines } = verdict(only, budget);
    expect(ok).toBe(false);
    expect(lines.filter((line) => line.over).map((line) => line.text)).toEqual([expect.stringContaining("for android")]);
    // a check told to expect one platform is satisfied by it
    expect(verdict(only, budget, ["ios"]).ok).toBe(true);
    expect(verdict(only, budget, ["android"]).ok).toBe(false);
  });

  it("fails an empty or cut-off bundle rather than call it within the budget", () => {
    for (const bytes of [0, 1, MIN_BUNDLE_BYTES - 1]) {
      const { ok, lines } = verdict([bundle("android", bytes), bundle("ios", 1_900_000)], budget);
      expect(ok, `${bytes}`).toBe(false);
      expect(lines[0]?.text).toContain("not a bundle");
    }
    expect(verdict([bundle("android", MIN_BUNDLE_BYTES), bundle("ios", MIN_BUNDLE_BYTES)], budget).ok).toBe(true);
  });
});

describe("the check as a command", () => {
  const Script = fileURLToPath(new URL("./bundle-budget.ts", import.meta.url));
  const run = (args: string[]) => spawnSync(process.execPath, [Script, ...args], { encoding: "utf8" });

  it("names the budget file it was given in the over-budget message, and the default one otherwise", () => {
    const root = exported({
      "dist/_expo/static/js/android/index-a.hbc": 2_500_000,
      "other-budget.json": JSON.stringify({ ...budget, hbcBytes: 2_000_000 }),
    });
    const given = run(["check", join(root, "dist"), "--platform", "android", "--budget", join(root, "other-budget.json")]);
    expect(given.status).toBe(1);
    expect(given.stdout).toContain(`over its budget of 2.00 MB (${join(root, "other-budget.json")})`);
    expect(given.stdout).not.toContain("(tools/bundle-budget.json)");
    const shipped = run(["check", join(root, "dist"), "--platform", "android"]);
    expect(shipped.status).toBe(0);
  });

  it("prints a one-byte overage in bytes, not as 0.00 MB", () => {
    const { lines } = verdict([bundle("android", 2_000_001)], budget, ["android"]);
    expect(lines[0]?.text).toContain("1 byte over its budget");
    expect(lines[0]?.text).not.toContain("0.00 MB over");
  });
});

describe("what the bundle is made of", () => {
  // two lines of generated code: `aaaaaaaaaa` (from source 0) and `bbbbbbbbbbcccccccccc` (source 1 for ten bytes, then source 0 again)
  const code = "aaaaaaaaaa\nbbbbbbbbbbcccccccccc";
  // VLQ: segment [generatedColumn, sourceIndexDelta, originalLine, originalColumn]
  // line 1: [0, 0, 0, 0] -> "AAAA"; line 2: [0, +1, 0, 0] -> "ACAA", then [10, -1, 0, 0] -> "UDAA" (10 = "U", -1 = "D")
  const map = { sources: ["/apps/app/src/features/chat/a.ts", "/node_modules/.pnpm/zod@4.0.0/node_modules/zod/index.js"], mappings: "AAAA;ACAA,UDAA" };

  it("owns the text from a mapping to the next on its line, and from the last to the line's end", () => {
    const bytes = bytesBySource(code, map);
    expect(bytes.get("/apps/app/src/features/chat/a.ts")).toBe(10 + 10);
    expect(bytes.get("/node_modules/.pnpm/zod@4.0.0/node_modules/zod/index.js")).toBe(10);
  });

  it("names a package for its files under node_modules, and an area of the app for the rest", () => {
    expect(ownerOf("/node_modules/.pnpm/@sentry+core@10.75.0/node_modules/@sentry/core/build/x.js")).toBe("@sentry/core");
    expect(ownerOf("/node_modules/.pnpm/a@1/node_modules/a/node_modules/b/index.js")).toBe("b");
    expect(ownerOf("/apps/app/src/features/mepedia/graph/x.ts")).toBe("apps/app/src/features/mepedia");
    expect(ownerOf("/packages/protocol/src/client/x.ts")).toBe("packages/protocol/src");
  });

  it("ranks owners by bytes and leaves out the bundler's own", () => {
    const top = topOwners(
      new Map([
        ["/apps/app/src/features/chat/a.ts", 5],
        ["/apps/app/src/features/chat/b.ts", 7],
        ["/node_modules/.pnpm/zod@4/node_modules/zod/x.js", 10],
        ["__prelude__", 99],
      ]),
      5,
    );
    expect(top).toEqual([
      { owner: "apps/app/src/features/chat", bytes: 12 },
      { owner: "zod", bytes: 10 },
    ]);
  });
});
