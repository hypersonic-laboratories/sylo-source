import { describe, expect, it } from "vitest";

import { historyStep, monthShort, monthsFraction } from "./history-view";

const base = { from: "2023-01-02", to: "2025-12-30", messages: 15_000, read: 0 } as const;

describe("history-view", () => {
  it("names a month in its short form from a day", () => {
    expect(monthShort("2023-12-31")).toBe("Dec 2023");
  });

  it("measures how far across the months the reading is, by the day", () => {
    expect(monthsFraction({ ...base, day: "2023-01-02" })).toBe(0);
    expect(monthsFraction({ ...base, day: "2025-12-30" })).toBe(1);
    const half = monthsFraction({ ...base, day: "2024-07-01" });
    expect(half).toBeGreaterThan(0.45);
    expect(half).toBeLessThan(0.55);
    expect(monthsFraction(base)).toBe(0);
    expect(monthsFraction({ from: "2024-01-01", to: "2024-01-01", day: "2024-01-01" })).toBe(1);
  });

  it("is across the months while it reads, by the day it has reached", () => {
    expect(historyStep({ ...base, phase: "reading", day: "2024-03-05", read: 4000 })).toMatchObject({
      kind: "reading",
      months: { from: "Jan 2023", to: "Dec 2025" },
    });
    expect(historyStep({ ...base, phase: "reading" })).toMatchObject({ kind: "reading", fraction: 0 });
  });

  it("tidies, then writes pages across the pages done", () => {
    expect(historyStep({ ...base, phase: "merging", day: "2025-12-30" })).toEqual({ kind: "merging", fraction: 1 });
    const pages = historyStep({ ...base, phase: "pages", pages: { done: 38, of: 168 } });
    expect(pages.kind).toBe("pages");
    expect(pages.fraction).toBeCloseTo(38 / 168);
    expect(historyStep({ ...base, phase: "pages" })).toEqual({ kind: "pages" });
  });

  it("keeps the bar where it stood while it waits", () => {
    const soon = historyStep({ ...base, phase: "paused", paused: "provider", day: "2024-03-05" });
    expect(soon.kind).toBe("paused");
    expect(soon.months).toBeDefined();
    const sparks = historyStep({ ...base, phase: "paused", paused: "sparks", pages: { done: 10, of: 40 } });
    expect(sparks).toMatchObject({ kind: "paused", fraction: 0.25 });
    expect(sparks.months).toBeUndefined();
  });

  it("is done", () => {
    expect(historyStep({ ...base, phase: "done" })).toEqual({ kind: "done", fraction: 1 });
  });

  it("carries no words: what it says of the import is the server's status (C1)", () => {
    for (const phase of ["reading", "merging", "pages", "paused", "done"] as const)
      expect(Object.keys(historyStep({ ...base, phase, day: "2024-03-05" }))).not.toContain("text");
  });
});
