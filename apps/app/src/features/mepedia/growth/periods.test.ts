// The periods the growth screen steps through: their words, their edges and the step between them.
import { describe, expect, it } from "vitest";

import { agoWords, DEFAULT_MODE, modes, periodAt, rangeWords, reachOf, stepPeriod, whenWords } from "./periods";

// a Saturday afternoon, so the week (Monday to Sunday) began on the 19th and ends on the 25th
const NOW = new Date(2026, 9, 24, 15, 30).getTime();
const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime();

describe("periods", () => {
  it("opens on Week, with Day, Week, Month and Year to pick from", () => {
    expect(DEFAULT_MODE).toBe("week");
    expect(modes().map((m) => m.id)).toEqual(["day", "week", "month", "year"]);
  });

  it("reads this week from Monday to Sunday, with the dates under the title", () => {
    const p = periodAt("week", NOW, NOW);
    expect(p).toMatchObject({ title: "This week", sub: "Oct 19 - 25", current: true, last: false });
    expect(new Date(p.start).getDay()).toBe(1);
    // by the local calendar, not 7 x 24 h: a week holding a clock change (Europe's on the 25th) is 167 or 169 hours long
    expect(p.start).toBe(new Date(2026, 9, 19).getTime());
    expect(p.end).toBe(new Date(2026, 9, 26).getTime());
  });

  it("names today, yesterday and then the date", () => {
    expect(periodAt("day", NOW, NOW)).toMatchObject({ title: "Today", sub: "Sat, Oct 24" });
    expect(periodAt("day", NOW - 86_400_000, NOW)).toMatchObject({ title: "Yesterday", sub: "Fri, Oct 23" });
    expect(periodAt("day", at(2026, 10, 12), NOW)).toMatchObject({ title: "Mon, Oct 12", sub: "12 days ago", current: false });
  });

  it("names a past week by its dates and the last one as last week", () => {
    expect(periodAt("week", at(2026, 10, 14), NOW)).toMatchObject({ title: "Last week", sub: "Oct 12 - 18", last: true });
    expect(periodAt("week", at(2026, 9, 2), NOW)).toMatchObject({ title: "Aug 31 - Sep 6", sub: "8 weeks ago" });
  });

  it("names a week that spans two months or two years with both ends", () => {
    expect(periodAt("week", at(2026, 10, 28), NOW).title).toBe("Oct 26 - Nov 1");
    expect(rangeWords(new Date(2025, 11, 29).getTime(), new Date(2026, 0, 5).getTime(), NOW)).toBe("Dec 29, 2025 - Jan 4");
    expect(periodAt("week", at(2025, 6, 4), NOW).title).toBe("Jun 2 - 8, 2025");
  });

  it("names a month and a year as the month's name and the year", () => {
    expect(periodAt("month", NOW, NOW)).toMatchObject({ title: "October", sub: "2026", current: true });
    expect(periodAt("month", at(2026, 9, 9), NOW)).toMatchObject({ title: "September", sub: "2026", last: true });
    expect(periodAt("year", NOW, NOW)).toMatchObject({ title: "2026", sub: "So far this year", current: true });
    expect(periodAt("year", at(2025, 3, 3), NOW)).toMatchObject({ title: "2025", sub: "Jan - Dec", last: true });
  });

  it("steps by one period of its own size, across the edges of months and years", () => {
    const week = periodAt("week", NOW, NOW);
    expect(stepPeriod(week, -1, NOW)).toMatchObject({ title: "Last week", sub: "Oct 12 - 18" });
    expect(stepPeriod(stepPeriod(week, -1, NOW), 1, NOW).start).toBe(week.start);
    const jan = periodAt("month", at(2026, 1, 15), NOW);
    expect(stepPeriod(jan, -1, NOW)).toMatchObject({ title: "December", sub: "2025" });
    const day = periodAt("day", at(2026, 3, 1), NOW);
    expect(stepPeriod(day, -1, NOW).title).toBe("Sat, Feb 28");
    expect(stepPeriod(periodAt("year", NOW, NOW), -1, NOW).title).toBe("2025");
  });

  it("keeps whole days across a clock change", () => {
    const march = periodAt("week", at(2026, 3, 25), NOW);
    expect(new Date(march.start).getHours()).toBe(0);
    expect(new Date(march.end).getHours()).toBe(0);
    expect(new Date(march.end).getDay()).toBe(1);
  });

  it("reaches now in a period that is still going, else its last moment", () => {
    expect(reachOf(periodAt("week", NOW, NOW), NOW)).toBe(NOW);
    const past = periodAt("week", at(2026, 10, 14), NOW);
    expect(reachOf(past, NOW)).toBe(past.end - 1);
  });

  it("says how long ago in the size that fits", () => {
    const day = (n: number) => new Date(2026, 9, 24 - n).getTime();
    expect(agoWords(day(1), NOW)).toBe("1 day ago");
    expect(agoWords(day(10), NOW)).toBe("10 days ago");
    expect(agoWords(day(30), NOW)).toBe("4 weeks ago");
    expect(agoWords(day(200), NOW)).toBe("7 months ago");
    expect(agoWords(day(800), NOW)).toBe("2 years ago");
  });

  it("says each period inside a sentence", () => {
    expect(whenWords(periodAt("day", NOW, NOW), NOW)).toBe("today");
    expect(whenWords(periodAt("day", at(2026, 10, 12), NOW), NOW)).toBe("on Mon, Oct 12");
    expect(whenWords(periodAt("week", NOW, NOW), NOW)).toBe("this week");
    expect(whenWords(periodAt("week", at(2026, 10, 14), NOW), NOW)).toBe("last week");
    expect(whenWords(periodAt("week", at(2026, 9, 2), NOW), NOW)).toBe("the week of Aug 31");
    expect(whenWords(periodAt("month", at(2026, 9, 9), NOW), NOW)).toBe("in September");
    expect(whenWords(periodAt("month", at(2025, 9, 9), NOW), NOW)).toBe("in September 2025");
    expect(whenWords(periodAt("month", NOW, NOW), NOW)).toBe("this month");
    expect(whenWords(periodAt("year", NOW, NOW), NOW)).toBe("this year");
    expect(whenWords(periodAt("year", at(2025, 5, 5), NOW), NOW)).toBe("in 2025");
  });
});
