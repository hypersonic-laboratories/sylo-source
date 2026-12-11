import { describe, expect, it } from "vitest";

import { periodAt } from "../growth/periods";
import { captionWords, endWords } from "./caption";

// Friday 30 Oct 2026, noon
const NOW = new Date(2026, 9, 30, 12).getTime();

describe("the line under the graph says as of when", () => {
  it("is now for the period that holds now", () => {
    for (const mode of ["day", "week", "month", "year"] as const) expect(endWords(periodAt(mode, NOW, NOW), NOW)).toBe("now");
  });
  it("is the day a past period ended on, not now", () => {
    const lastWeek = periodAt("week", new Date(2026, 9, 21).getTime(), NOW);
    expect(lastWeek.current).toBe(false);
    expect(endWords(lastWeek, NOW)).toBe("by Oct 25");
    expect(endWords(periodAt("month", new Date(2026, 8, 10).getTime(), NOW), NOW)).toBe("by Sep 30");
    expect(endWords(periodAt("day", new Date(2026, 9, 29).getTime(), NOW), NOW)).toBe("by Oct 29");
  });
  it("names the year when it is not this one", () => {
    expect(endWords(periodAt("year", new Date(2025, 5, 1).getTime(), NOW), NOW)).toBe("by Dec 31, 2025");
  });
  it("makes the caption of counts and the word", () => {
    expect(captionWords(700, 58, "by Oct 25")).toBe("700 facts · 58 pages · by Oct 25");
    expect(captionWords(1, 1, "now")).toBe("1 fact · 1 page · now");
    expect(captionWords(1234, 0, "now")).toBe("1,234 facts · 0 pages · now");
  });
});
