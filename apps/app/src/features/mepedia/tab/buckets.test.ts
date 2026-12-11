import { fastest } from "@sylo/growth";
import { describe, expect, it } from "vitest";
import { buildIndex } from "../growth/aggregate";
import { periodAt } from "../growth/periods";
import { barsOf, heightsOf, lastBar, niceTop, stepPick } from "./buckets";
import { demoFixture, type Fixture, makeFixture, scaleFixture } from "./fixture";

/** The test timeout is only for a hang: a loaded runner must not be what trips it. */
const HANG_MS = 60_000;

describe("timeline bars follow the pill", () => {
  const fx = demoFixture();
  const index = buildIndex(fx.facts, fx.pages, fx.now);
  const bars = (mode: "day" | "week" | "month" | "year") => barsOf(index, periodAt(mode, fx.now, fx.now));

  it("Day is 24 hours, Week 7 days, Month its days, Year 12 months", () => {
    expect(bars("day").bars).toHaveLength(24);
    expect(bars("week").bars).toHaveLength(7);
    expect(bars("month").bars).toHaveLength(31);
    expect(bars("year").bars).toHaveLength(12);
  });
  it("the bars add up to the period's facts, and none is dropped", () => {
    for (const mode of ["day", "week", "month", "year"] as const) {
      const p = periodAt(mode, fx.now, fx.now);
      const inside = fx.facts.filter((f) => f.at >= p.start && f.at < p.end).length;
      expect(bars(mode).total).toBe(inside);
    }
  });
  it("bars after now are future and empty", () => {
    const week = bars("week").bars;
    expect(week.filter((b) => b.future).length).toBe(2);
    expect(week.filter((b) => b.future).every((b) => b.facts === 0)).toBe(true);
  });
  it("heights stay within 0 to 1 under the grid's nice top", () => {
    for (const h of heightsOf(bars("week"))) expect(h).toBeLessThanOrEqual(1);
    expect(niceTop(143)).toBe(200);
  });
});

describe("scale: 5,000 facts, 1,500 pages", () => {
  // A wall-clock bound on the bar sets measures the runner's load, not the lookups. Answering from lookups does not depend on how many facts the
  // index holds, so the same 1,600 bar sets are answered from an index of a tenth of the facts and from the full one, and what is bounded is how
  // much slower the full one is: about 1 from lookups, about 10 from a scan of the facts for each pill.
  const barSets = (fx: Fixture, index: ReturnType<typeof buildIndex>) => (): number => {
    let n = 0;
    for (let k = 0; k < 400; k++)
      for (const mode of ["day", "week", "month", "year"] as const) n += barsOf(index, periodAt(mode, fx.now - k * 86_400_000, fx.now)).bars.length;
    return n;
  };

  it(
    "builds the index once and answers every pill from lookups",
    () => {
      const fx = scaleFixture();
      expect(fx.facts.length).toBeGreaterThanOrEqual(4900);
      expect(fx.pages.length).toBe(1500);
      const tenth = makeFixture({ pages: 150, facts: 500, seed: 29, months: 14, busyWeek: 26 });
      const full = barSets(fx, buildIndex(fx.facts, fx.pages, fx.now));
      const few = barSets(tenth, buildIndex(tenth.facts, tenth.pages, tenth.now));
      // the same sets over the same days: a bar for each, whatever the facts
      expect(full()).toBe(few());
      const small = fastest(() => void few());
      const large = fastest(() => void full());
      expect(large / Math.max(small, 0.01), `1,600 bar sets took ${small} ms over 500 facts and ${large} ms over 5,000`).toBeLessThan(4);
    },
    HANG_MS,
  );
});

// Periods and bars are by the calendar in the device's own zone, so the edges below run in zones that make them hard.
function inZone<T>(zone: string, run: () => T): T {
  const was = process.env.TZ;
  process.env.TZ = zone;
  try {
    return run();
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
}

describe("period edges", () => {
  const ny = "America/New_York";
  const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m, d, h, min).getTime();
  const fill = (times: number[], now: number) =>
    buildIndex(
      times.map((t, i) => ({ key: `k${i}`, lineId: `l${i}`, text: "t", at: t, sensitive: false })),
      [],
      now,
    );

  it("the zone can be set for a test", () => {
    inZone(ny, () => expect(new Date(2026, 2, 8, 12).getTimezoneOffset()).toBe(240));
    inZone("Asia/Tokyo", () => expect(new Date(2026, 2, 8, 12).getTimezoneOffset()).toBe(-540));
  });

  it("Sunday 23:59 and Monday 00:00 are in different weeks", () => {
    for (const zone of [ny, "Europe/Lisbon", "Pacific/Auckland"]) {
      inZone(zone, () => {
        const now = at(2026, 9, 30, 12);
        const sunday = at(2026, 9, 25, 23, 59);
        const monday = at(2026, 9, 26, 0, 0);
        const index = fill([sunday, monday], now);
        const thisWeek = barsOf(index, periodAt("week", now, now));
        const lastWeek = barsOf(index, periodAt("week", at(2026, 9, 21), now));
        expect(thisWeek.total).toBe(1);
        expect(thisWeek.bars[0]?.facts).toBe(1);
        expect(lastWeek.total).toBe(1);
        expect(lastWeek.bars[6]?.facts).toBe(1);
      });
    }
  });

  it("a month has its own number of days: 28 in February, 29 in a leap year, 30 and 31", () => {
    const now = at(2028, 11, 31, 12);
    const index = fill([], now);
    const days = (y: number, m: number) => barsOf(index, periodAt("month", at(y, m, 10), now)).bars.length;
    expect(days(2026, 1)).toBe(28);
    expect(days(2028, 1)).toBe(29);
    expect(days(2026, 3)).toBe(30);
    expect(days(2026, 0)).toBe(31);
  });
  it("a leap day's fact lands in its own bar, and the bars add up", () => {
    const now = at(2028, 2, 5, 12);
    const index = fill([at(2028, 1, 29, 10), at(2028, 1, 1, 0), at(2028, 1, 29, 23, 59), at(2028, 2, 1, 0)], now);
    const feb = barsOf(index, periodAt("month", at(2028, 1, 10), now));
    expect(feb.bars[28]?.facts).toBe(2);
    expect(feb.bars[0]?.facts).toBe(1);
    expect(feb.total).toBe(3);
  });
  it("a year has twelve months, the facts of a leap year's last day in December", () => {
    const now = at(2028, 5, 1, 12);
    const index = fill([at(2027, 11, 31, 23, 59), at(2028, 0, 1, 0)], now);
    expect(barsOf(index, periodAt("year", at(2027, 6, 1), now)).bars[11]?.facts).toBe(1);
    expect(barsOf(index, periodAt("year", at(2028, 6, 1), now)).bars[0]?.facts).toBe(1);
  });

  it("the day the clocks go forward has 23 hourly bars, none empty-ended and none named twice", () => {
    inZone(ny, () => {
      const now = at(2026, 2, 9, 12);
      const index = fill([at(2026, 2, 8, 1, 30), at(2026, 2, 8, 3, 30)], now);
      const day = barsOf(index, periodAt("day", at(2026, 2, 8, 12), now));
      expect(day.bars).toHaveLength(23);
      expect(day.bars.every((b) => b.end > b.start)).toBe(true);
      const titles = day.bars.map((b) => b.title);
      expect(new Set(titles).size).toBe(titles.length);
      expect(titles).not.toContain("2 AM");
      expect(titles.filter((t) => t === "3 AM")).toHaveLength(1);
      expect(new Set(day.bars.map((b) => b.start)).size).toBe(day.bars.length);
      expect(day.bars.at(-1)?.end).toBe(periodAt("day", at(2026, 2, 8, 12), now).end);
      expect(day.total).toBe(2);
    });
  });
  it("the day the clocks go back has 25 hourly bars, the repeated hour told apart, the total right", () => {
    inZone(ny, () => {
      const now = at(2026, 10, 2, 12);
      const index = fill([at(2026, 10, 1, 0, 30), at(2026, 10, 1, 12, 0), at(2026, 10, 1, 23, 30)], now);
      const day = barsOf(index, periodAt("day", at(2026, 10, 1, 12), now));
      expect(day.bars).toHaveLength(25);
      const titles = day.bars.map((b) => b.title);
      expect(new Set(titles).size).toBe(titles.length);
      expect(titles.filter((t) => t.startsWith("1 AM"))).toHaveLength(2);
      expect(day.bars.at(-1)?.end).toBe(periodAt("day", at(2026, 10, 1, 12), now).end);
      expect(day.total).toBe(3);
    });
  });
  it("an ordinary day is 24 bars with the marks at 12 AM, 6 AM, 12 PM and 6 PM", () => {
    inZone(ny, () => {
      const now = at(2026, 5, 10, 12);
      const day = barsOf(fill([], now), periodAt("day", now, now));
      expect(day.bars).toHaveLength(24);
      expect(day.marks.map((m) => m.label)).toEqual(["12 AM", "6 AM", "12 PM", "6 PM"]);
    });
  });
});

describe("stepping along the bars without touch", () => {
  const fx2 = demoFixture();
  const index2 = buildIndex(fx2.facts, fx2.pages, fx2.now);
  const week = barsOf(index2, periodAt("week", fx2.now, fx2.now));
  const last = lastBar(week);
  it("starts at the first bar going forward and at the last bar that is not in the future going back", () => {
    expect(stepPick(week, null, 1)).toBe(0);
    expect(stepPick(week, null, -1)).toBe(last);
  });
  it("moves one bar and holds at the ends, never onto a bar in the future", () => {
    expect(stepPick(week, 2, 1)).toBe(3);
    expect(stepPick(week, 2, -1)).toBe(1);
    expect(stepPick(week, 0, -1)).toBe(0);
    expect(stepPick(week, last, 1)).toBe(last);
    expect(week.bars[last + 1]?.future ?? true).toBe(true);
  });
});
