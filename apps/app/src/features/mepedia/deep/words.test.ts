import { describe, expect, it } from "vitest";
import type { Plan } from "../../settings/sparks";
import type { History } from "./history";
import { type Cover, coverOf, estimateWords, heldWords, readingWords, readyLines, spanWords } from "./words";

const base: History = {
  text: "x",
  messages: 40,
  conversations: 3,
  memoryLines: 0,
  held: 40,
  undated: 0,
  repeats: 0,
  bytes: 1,
  from: "2026-01-02",
  to: "2026-03-04",
};

describe("readyLines", () => {
  it("says what the export holds and the span of it, that all of it is read oldest first, and how long that takes", () => {
    const lines = readyLines(base);
    expect(lines).toEqual([
      "40 messages from you in 3 conversations, Jan 2026 to Mar 2026.",
      "Sylo reads all of it, oldest first, and dates every fact by the day you said it.",
      estimateWords(40),
    ]);
    expect(lines.join(" ")).not.toMatch(/Spark/u);
  });

  it("adds what the plan covers when the plan is known", () => {
    expect(readyLines(base, { left: 1e12, limit: 2e12, renews: SUNDAY })[2]).toBe(`${estimateWords(40)} Your plan covers it.`);
  });

  it("names the service's own notes, as a conversation of their own that is not counted among the chats", () => {
    expect(heldWords({ messages: 5, conversations: 1, memoryLines: 5 })).toBe("5 lines of what it remembers about you.");
    expect(heldWords({ messages: 41, conversations: 4, memoryLines: 1 })).toBe(
      "40 messages from you in 3 conversations, and 1 line of what it remembers about you.",
    );
  });

  it("gives one month as one month", () => {
    expect(spanWords({ from: "2026-03-01", to: "2026-03-30" })).toBe("Mar 2026");
    expect(spanWords({})).toBeUndefined();
  });
});

// a Sunday morning, local time: the day a plan renews on
const SUNDAY = new Date(2026, 10, 8, 3).getTime();
const cover = (left: number, limit: number | null = 10e9): Cover => ({ left, limit, renews: SUNDAY });

describe("estimateWords", () => {
  it("is the protocol's estimate in time alone where the plan is not known (G4)", () => {
    // 15,126 messages: 168 pages, 88.2 + 16.8 minutes, rounded up
    expect(estimateWords(15_126)).toBe("About 1 h 46 min.");
    // 2,354 messages: 26 pages, 13.7 + 2.6 minutes
    expect(estimateWords(2_354)).toBe("About 17 min.");
    expect(estimateWords(1)).toBe("About 1 min.");
  });

  it("says the plan covers it when what is left this week is enough (G4)", () => {
    expect(estimateWords(15_126, cover(5e9))).toBe("About 1 h 46 min. Your plan covers it.");
    expect(estimateWords(1, cover(1))).toMatch(/^About 1 min\./u);
  });

  it("says what part this week covers, and when the rest carries on (G4)", () => {
    // 15,126 messages need about 3.3B Sparks
    expect(estimateWords(15_126, cover(1.1e9))).toBe(
      "About 1 h 46 min. Your plan covers about a third of it this week; the rest carries on when it renews on Sunday.",
    );
    expect(estimateWords(15_126, cover(1.65e9))).toContain("about half of it");
    expect(estimateWords(15_126, cover(0.33e9))).toContain("about a tenth of it");
    expect(estimateWords(15_126, cover(3.0e9))).toContain("most of it");
    expect(estimateWords(15_126, cover(0.05e9))).toContain("a little of it");
    expect(estimateWords(15_126, cover(3.28e9))).toContain("nearly all of it");
  });

  it("says it starts when the plan renews where nothing is left (G4)", () => {
    expect(estimateWords(15_126, cover(0))).toBe("About 1 h 46 min. It starts when your plan renews on Sunday.");
  });

  it("says time alone for a plan with no limit", () => {
    expect(estimateWords(15_126, cover(0, null))).toBe("About 1 h 46 min.");
  });

  it("never says Sparks, for any plan (G4)", () => {
    for (const each of [undefined, cover(1e12), cover(1.1e9), cover(0), cover(0, null)]) expect(estimateWords(15_126, each)).not.toMatch(/spark/iu);
  });
});

describe("coverOf", () => {
  const plan = (sparks: Partial<Plan["sparks"]>): Plan => ({
    tier: "pro",
    name: "Pro",
    sparks: { used: 4, limit: 10, refillsAt: SUNDAY, exact: true, ...sparks },
    storage: { used: 0, limit: null },
  });
  it("is what is left of the week, only where the app is sure of it", () => {
    expect(coverOf(plan({}))).toEqual({ left: 6, limit: 10, renews: SUNDAY });
    expect(coverOf(plan({ used: 12 }))?.left).toBe(0);
    expect(coverOf(plan({ exact: false }))).toBeUndefined();
    expect(coverOf(plan({ limit: null }))).toBeUndefined();
    expect(coverOf(undefined)).toBeUndefined();
  });
});

describe("readingWords", () => {
  it("counts the files and the parts it is opening", () => {
    expect(readingWords(undefined)).toBe("Opening it…");
    expect(readingWords({ file: 2, files: 3, part: 1, parts: 1 })).toBe("Opening file 2 of 3…");
    expect(readingWords({ file: 1, files: 1, part: 4, parts: 27 })).toBe("Reading 4 of 27…");
  });
});
