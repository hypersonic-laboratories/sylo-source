// The range control's time: keys the wire uses, the span a day sits in, and the words for each.

import { isPeriodKey } from "@sylo/protocol/client/journal-items";
import { describe, expect, it } from "vitest";

import { addDays, canGoLater, daysOfMonth, daysOfWeek, isCurrent, monthsOfYear, periodOf, shift, startOf, stepped, titleOf, weekStart } from "./span";

const TODAY = "2026-11-04"; // a Wednesday

describe("the spans", () => {
  it("names a week by its Monday, and every key is one the wire takes", () => {
    expect(weekStart("2026-11-04")).toBe("2026-11-02");
    expect(weekStart("2026-11-08")).toBe("2026-11-02");
    expect(weekStart("2026-11-09")).toBe("2026-11-09");
    for (const range of ["week", "month", "year"] as const) {
      const p = periodOf(range, TODAY);
      expect(isPeriodKey(p.kind, p.key)).toBe(true);
    }
    expect(periodOf("month", TODAY).key).toBe("2026-11");
    expect(periodOf("year", TODAY).key).toBe("2026");
    expect(periodOf("day", TODAY)).toEqual({ kind: "day", key: TODAY });
  });

  it("steps by the span, across months and years", () => {
    expect(shift("day", "2026-01-01", -1)).toBe("2025-12-31");
    expect(shift("week", TODAY, -1)).toBe("2026-10-26");
    expect(shift("month", "2026-01-31", -1)).toBe("2025-12-01");
    expect(shift("month", "2026-12-15", 1)).toBe("2027-01-01");
    expect(shift("year", TODAY, -1)).toBe("2025-01-01");
  });

  it("does not page past Today", () => {
    expect(canGoLater("day", TODAY, TODAY)).toBe(false);
    expect(canGoLater("day", "2026-11-03", TODAY)).toBe(true);
    expect(canGoLater("week", TODAY, TODAY)).toBe(false);
    expect(canGoLater("week", "2026-10-28", TODAY)).toBe(true);
    expect(canGoLater("month", "2026-10-10", TODAY)).toBe(true);
    expect(canGoLater("month", TODAY, TODAY)).toBe(false);
    expect(canGoLater("year", TODAY, TODAY)).toBe(false);
    expect(isCurrent("week", "2026-11-08", TODAY)).toBe(true);
    expect(isCurrent("week", "2026-11-09", TODAY)).toBe(false);
  });

  it("lists the days of a week, the days of a month and the months of a year", () => {
    expect(daysOfWeek(TODAY)).toEqual(["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08"]);
    expect(daysOfMonth("2026-02-10")).toHaveLength(28);
    expect(daysOfMonth("2028-02-10")).toHaveLength(29);
    expect(monthsOfYear(TODAY)[0]).toBe("2026-01");
    expect(monthsOfYear(TODAY)).toHaveLength(12);
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(startOf("year", TODAY)).toBe("2026-01-01");
  });

  it("says where you are in plain words", () => {
    expect(titleOf("day", TODAY, TODAY)).toBe("Today");
    expect(titleOf("day", "2026-11-03", TODAY)).toBe("Yesterday");
    expect(titleOf("day", "2026-10-29", TODAY)).toBe("Thu, Oct 29");
    expect(titleOf("week", TODAY, TODAY)).toBe("This week");
    expect(titleOf("week", "2026-10-28", TODAY)).toBe("Oct 26 to Nov 1");
    expect(titleOf("week", "2026-10-14", TODAY)).toBe("Oct 12 to 18");
    expect(titleOf("month", TODAY, TODAY)).toBe("November 2026");
    expect(titleOf("year", TODAY, TODAY)).toBe("2026");
  });
});

describe("the day a screen holds as it steps", () => {
  // `held` is the screen's own day: none while it follows Today, as `nav.tsx` keeps it.
  const dayShown = (held: string | undefined, today: string) => held ?? today;

  it("keeps following Today after stepping back and forward, so midnight moves it on", () => {
    for (const range of ["day", "week", "month", "year"] as const) {
      const back = stepped(range, undefined, TODAY, -1);
      expect(back).toBeDefined();
      expect(dayShown(back, TODAY)).not.toBe(TODAY);
      // forward again lands on the span that holds Today: nothing is held, it follows
      expect(stepped(range, back, TODAY, 1)).toBeUndefined();
    }
    // midnight passes under a screen that went back and forward: it is on the new day, not on the day it was stepped to
    const forward = stepped("day", stepped("day", undefined, TODAY, -1), TODAY, 1);
    expect(dayShown(forward, "2026-11-05")).toBe("2026-11-05");
  });

  it("holds the day it stepped to while it is not Today's span, and does not go past Today", () => {
    expect(stepped("day", "2026-10-20", TODAY, 1)).toBe("2026-10-21");
    expect(stepped("day", "2026-10-20", TODAY, -1)).toBe("2026-10-19");
    expect(stepped("day", undefined, TODAY, 1)).toBeUndefined();
    expect(stepped("day", "2026-11-03", TODAY, 1)).toBeUndefined();
    expect(stepped("week", "2026-10-26", TODAY, 1)).toBeUndefined();
    expect(stepped("month", "2026-09-01", TODAY, 1)).toBe("2026-10-01");
  });
});
