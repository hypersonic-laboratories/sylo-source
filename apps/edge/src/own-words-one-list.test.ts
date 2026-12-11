// The ask words, the run words and the time words have one definition, `packages/loop/src/own-words.ts`; no other file of the loop or the edge redefines or copies them.
import { describe, expect, it } from "vitest";

// @ts-expect-error vite replaces `import.meta.glob` when it bundles this test; the edge project loads no vite client types.
const SOURCES: Readonly<Record<string, string>> = import.meta.glob(
  ["./**/*.ts", "../../../packages/loop/src/**/*.ts", "!./**/*.test.ts", "!../../../packages/loop/src/**/*.test.ts"],
  { query: "?raw", import: "default", eager: true },
);

const OWN = "../../../packages/loop/src/own-words.ts";

describe("one list of words", () => {
  it("is defined in own-words.ts alone", () => {
    const defines = /(?:const|let|var|function)\s+(?:ACT_ASKS|RUN_ASKS|RUN_STOPS|TIME_NAMED|ASKED|asksFor)\b/u;
    const others = Object.entries(SOURCES).filter(([path]) => path !== OWN);
    expect(Object.keys(SOURCES)).toContain(OWN);
    expect(others.length).toBeGreaterThan(100);
    expect(others.filter(([, text]) => defines.test(text)).map(([path]) => path)).toEqual([]);
    expect(defines.test(SOURCES[OWN] as string)).toBe(true);
    // and the patterns themselves are not copied: the remind words appear nowhere else
    expect(others.filter(([, text]) => text.includes("alert me|ping me|nudge me")).map(([path]) => path)).toEqual([]);
  });

  it("P1-i (headsup SPEC-R7): no question mark test and no regex over Sylo's own words stands in own-words.ts, the offer is a record", () => {
    const source = SOURCES[OWN] as string;
    expect(source).not.toMatch(/includes\(["']\?["']\)/u);
    expect(source).not.toMatch(/\banswered\b/u);
    expect(source).toMatch(/offered/u);
  });
});
