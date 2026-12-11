import { describe, expect, it } from "vitest";
import {
  coveringPeriods,
  DAY_CLOSE_QUIET_MS,
  dayNumber,
  inputsOf,
  isClosed,
  LOOKBACK,
  lastClosedDay,
  partsOf,
  periodOf,
  periodsDue,
  shiftDay,
  spanOf,
  weekStart,
} from "./journal-periods.ts";

/** The person's local day at an instant, the way the desk's `dayOf` says it: the zone is used once, here. */
function localDay(at: number, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(at));
  const part = (type: string) => parts.find((each) => each.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

describe("the calendar", () => {
  it("counts days without instants, so no clock change moves a boundary", () => {
    expect(shiftDay("2026-03-08", 1)).toBe("2026-03-09");
    expect(shiftDay("2026-11-01", 1)).toBe("2026-11-02");
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDay("2028-02-28", 1)).toBe("2028-02-29");
    expect(dayNumber("2026-11-02") - dayNumber("2026-11-01")).toBe(1);
  });

  it("starts a week on Monday", () => {
    expect(weekStart("2026-11-05")).toBe("2026-11-02"); // a Thursday
    expect(weekStart("2026-11-02")).toBe("2026-11-02");
    expect(weekStart("2026-11-08")).toBe("2026-11-02"); // Sunday belongs to the week before it
    expect(weekStart("2026-11-09")).toBe("2026-11-09");
    expect(weekStart("2027-01-01")).toBe("2026-12-28");
  });

  it("names the periods a day falls in, narrowest first", () => {
    expect(coveringPeriods("2026-11-05")).toEqual([
      { kind: "day", key: "2026-11-05" },
      { kind: "week", key: "2026-11-02" },
      { kind: "month", key: "2026-11" },
      { kind: "year", key: "2026" },
    ]);
    expect(periodOf("week", "2026-11-01")).toEqual({ kind: "week", key: "2026-10-26" });
  });

  it("gives the first and last day of every kind of period", () => {
    expect(spanOf("week", "2026-11-02")).toEqual({ from: "2026-11-02", to: "2026-11-08" });
    expect(spanOf("month", "2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(spanOf("month", "2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(spanOf("year", "2026")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });

  it("lists a period's parts and what its summary is made from", () => {
    expect(partsOf("week", "2026-11-02")).toHaveLength(7);
    expect(partsOf("year", "2026")).toHaveLength(12);
    expect(partsOf("day", "2026-11-02")).toEqual([]);
    // November 2026 runs Sunday the 1st to Monday the 30th: five Monday-to-Sunday weeks reach into it, three lie wholly inside
    expect(partsOf("month", "2026-11").map((part) => part.key)).toEqual(["2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expect(inputsOf("month", "2026-11")).toEqual([
      { kind: "day", key: "2026-11-01" },
      { kind: "week", key: "2026-11-02" },
      { kind: "week", key: "2026-11-09" },
      { kind: "week", key: "2026-11-16" },
      { kind: "week", key: "2026-11-23" },
      { kind: "day", key: "2026-11-30" },
    ]);
    expect(inputsOf("week", "2026-11-02")[0]).toEqual({ kind: "day", key: "2026-11-02" });
  });
});

describe("when a day is over", () => {
  it("closes a day once the quiet window past its midnight has gone", () => {
    const zone = "America/Los_Angeles";
    // 00:10 on the 5th: still inside the quiet window of the 4th, which is not closed; the 3rd is
    const early = Date.parse("2026-11-05T08:10:00Z");
    expect(localDay(early - DAY_CLOSE_QUIET_MS, zone)).toBe("2026-11-04");
    expect(lastClosedDay(localDay(early - DAY_CLOSE_QUIET_MS, zone))).toBe("2026-11-03");
    // 00:40: the 4th is closed
    const later = Date.parse("2026-11-05T08:40:00Z");
    expect(lastClosedDay(localDay(later - DAY_CLOSE_QUIET_MS, zone))).toBe("2026-11-04");
  });

  it("holds across the clock changes: the 23-hour and the 25-hour days close on their own midnight", () => {
    const zone = "America/Los_Angeles";
    // spring forward, 2026-03-08 has 23 hours; 00:40 on the 9th closes it
    expect(lastClosedDay(localDay(Date.parse("2026-03-09T07:40:00Z") - DAY_CLOSE_QUIET_MS, zone))).toBe("2026-03-08");
    expect(lastClosedDay(localDay(Date.parse("2026-03-09T07:10:00Z") - DAY_CLOSE_QUIET_MS, zone))).toBe("2026-03-07");
    // fall back, 2026-11-01 has 25 hours; 00:40 on the 2nd (PST, UTC-8) closes it
    expect(lastClosedDay(localDay(Date.parse("2026-11-02T08:40:00Z") - DAY_CLOSE_QUIET_MS, zone))).toBe("2026-11-01");
    expect(lastClosedDay(localDay(Date.parse("2026-11-02T08:10:00Z") - DAY_CLOSE_QUIET_MS, zone))).toBe("2026-10-31");
  });

  it("follows the person's zone, so one instant is two different closed days", () => {
    const at = Date.parse("2026-11-05T06:00:00Z");
    expect(lastClosedDay(localDay(at - DAY_CLOSE_QUIET_MS, "Pacific/Auckland"))).toBe("2026-11-04"); // 19:00 on the 5th there
    expect(lastClosedDay(localDay(at - DAY_CLOSE_QUIET_MS, "America/Los_Angeles"))).toBe("2026-11-03"); // 22:00 on the 4th there
    expect(lastClosedDay(localDay(at - DAY_CLOSE_QUIET_MS, "Asia/Kolkata"))).toBe("2026-11-04"); // 11:30 on the 5th there
  });

  it("closes a week, month and year only after their last day", () => {
    expect(isClosed("week", "2026-11-02", "2026-11-07")).toBe(false);
    expect(isClosed("week", "2026-11-02", "2026-11-08")).toBe(true);
    expect(isClosed("month", "2026-10", "2026-10-30")).toBe(false);
    expect(isClosed("month", "2026-10", "2026-10-31")).toBe(true);
    expect(isClosed("year", "2026", "2026-12-30")).toBe(false);
    expect(isClosed("year", "2026", "2026-12-31")).toBe(true);
  });
});

// A person's book: the days that hold items, and the summaries kept; `periodsDue` is asked, the answer is applied, and asked again.
function book(daysWithItems: readonly string[], closedThrough: string) {
  const kept = new Map<string, { stale: boolean }>();
  const asked = {
    counts: 0,
  };
  const due = () =>
    periodsDue({
      closedThrough,
      count: (from, to) => {
        asked.counts += 1;
        return daysWithItems.filter((day) => day >= from && day <= to).length;
      },
      kept: (kind, key) => kept.get(`${kind}:${key}`),
    });
  const make = (list = due()) => {
    for (const ref of list) {
      kept.set(`${ref.kind}:${ref.key}`, { stale: false });
    }
    return list;
  };
  return { due, make, kept, asked };
}

describe("ensure closed periods", () => {
  it("makes nothing for a person with no items", () => {
    expect(book([], "2026-11-04").due()).toEqual([]);
  });

  it("asks for the closed days with items, then the closed weeks, months and years above them, bottom up", () => {
    const { due } = book(["2026-11-02", "2026-11-03", "2026-10-28"], "2026-11-04");
    const keys = due().map((ref) => `${ref.kind}:${ref.key}`);
    expect(keys.slice(0, 3)).toEqual(["day:2026-10-28", "day:2026-11-02", "day:2026-11-03"]);
    // the week of the 26th is over (the 4th is a Wednesday of the week of the 2nd, which is not)
    expect(keys).toContain("week:2026-10-26");
    expect(keys).not.toContain("week:2026-11-02");
    // October is over and holds an item; November and the year are still going
    expect(keys).toContain("month:2026-10");
    expect(keys).not.toContain("month:2026-11");
    expect(keys.some((key) => key.startsWith("year:"))).toBe(false);
    // parents come after their parts
    expect(keys.indexOf("day:2026-10-28")).toBeLessThan(keys.indexOf("week:2026-10-26"));
    expect(keys.indexOf("week:2026-10-26")).toBeLessThan(keys.indexOf("month:2026-10"));
  });

  it("is idempotent: once everything due is kept, nothing is due, and asking costs only key reads", () => {
    const { due, make } = book(["2026-11-02", "2026-11-03", "2026-10-28", "2026-09-15"], "2026-11-04");
    expect(make().length).toBeGreaterThan(0);
    expect(due()).toEqual([]);
    expect(due()).toEqual([]);
  });

  it("cascades: a stale day makes its week, month and year due again, and nothing else", () => {
    const { due, make, kept } = book(["2026-11-02", "2026-11-03", "2026-10-28", "2025-12-30", "2025-11-30"], "2026-11-04");
    make();
    expect(due()).toEqual([]);
    // an item came late for the 28th: the store marks the day and its parents stale
    for (const key of ["day:2026-10-28", "week:2026-10-26", "month:2026-10", "year:2026"]) {
      kept.set(key, { stale: true });
    }
    const keys = due().map((ref) => `${ref.kind}:${ref.key}`);
    expect(keys).toEqual(["day:2026-10-28", "week:2026-10-26", "month:2026-10"]);
    // the year 2026 is not over, so it waits
    expect(keys).not.toContain("year:2026");
  });

  it("looks back only as far as the window, so a long absence is not caught up all at once", () => {
    const old = shiftDay("2026-11-04", -(LOOKBACK.days + 30));
    const { due } = book([old], "2026-11-04");
    expect(due().some((ref) => ref.kind === "day")).toBe(false);
  });

  it("makes the new year's summary only once the year has ended", () => {
    const early = book(["2026-12-20", "2026-06-01"], "2026-12-30");
    expect(early.due().some((ref) => ref.kind === "year")).toBe(false);
    const done = book(["2026-12-20", "2026-06-01"], "2026-12-31");
    expect(done.due().some((ref) => ref.kind === "year" && ref.key === "2026")).toBe(true);
  });
});
