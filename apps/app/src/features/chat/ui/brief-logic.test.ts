import { BRIEF_CONDITIONS, BRIEF_KINDS, type UiBriefDate } from "@sylo/protocol/client/ui";
import { describe, expect, it } from "vitest";

import { addDays, degrees, formatDate, isNightHour, KINDS, marksOf, monthGrid, parseDate, skyOf, upcoming, weekdayInitials, weekSpan } from "./brief-logic";

describe("the sky of a forecast", () => {
  it("keeps drizzle light and turns showers and rain to a downpour at a high chance", () => {
    expect(skyOf("drizzle", false, 95)).toEqual({ condition: "drizzle", night: false });
    expect(skyOf("showers", false, 40)).toEqual({ condition: "showers", night: false });
    expect(skyOf("showers", false, 80)).toEqual({ condition: "rain", night: false });
    expect(skyOf("rain", false, 60)).toEqual({ condition: "showers", night: false });
    expect(skyOf("rain", false, 95)).toEqual({ condition: "rain", night: false });
  });

  it("reads a wet hour as a downpour too", () => {
    expect(skyOf("showers", false, 30, 85).condition).toBe("rain");
  });

  it("draws a moon only over a clear or partly cloudy sky", () => {
    expect(skyOf("clear", true, 0).night).toBe(true);
    expect(skyOf("partly", true, 0).night).toBe(true);
    expect(skyOf("storm", true, 90).night).toBe(false);
    expect(skyOf("clear", false, 0).night).toBe(false);
  });

  it("has a sky for every condition of the protocol", () => {
    for (const condition of BRIEF_CONDITIONS) expect(BRIEF_CONDITIONS).toContain(skyOf(condition, false, 0).condition);
    expect(skyOf("storm", false, 0).condition).toBe("storm");
    expect(skyOf("snow", false, 0).condition).toBe("snow");
  });
});

describe("the kinds of an item", () => {
  it("has a colour for every kind", () => {
    for (const kind of BRIEF_KINDS) expect(KINDS[kind].tint).toMatch(/^#[0-9A-F]{6}$/i);
    expect(Object.keys(KINDS).sort()).toEqual([...BRIEF_KINDS].sort());
  });

  it("gives each kind its own colour", () => {
    expect(new Set(BRIEF_KINDS.map((kind) => KINDS[kind].tint)).size).toBe(BRIEF_KINDS.length);
  });
});

describe("temperature", () => {
  it("rounds to whole degrees and never writes -0", () => {
    expect(degrees(54.6)).toBe("55°");
    expect(degrees(-0.4)).toBe("0°");
    expect(degrees(-3)).toBe("-3°");
  });
});

describe("dates", () => {
  it("reads only a real calendar day", () => {
    expect(parseDate("2026-11-14")).toEqual({ y: 2026, m: 11, d: 14 });
    expect(parseDate("2026-02-30")).toBeNull();
    expect(parseDate("14 Nov")).toBeNull();
  });

  it("makes the week from its first day, over a month's end", () => {
    expect(weekSpan("2026-11-14")).toEqual({ first: "2026-11-14", last: "2026-11-20" });
    expect(weekSpan("2026-11-28").last).toBe("2026-12-04");
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
  });

  it("lays a month out in whole weeks from Sunday, with today named", () => {
    const grid = monthGrid("2026-11-14");
    expect(grid).toMatchObject({ year: 2026, month: 11, count: 30, today: 14 });
    // 1 November 2026 is a Sunday: no blanks before it, and the last row ends on a blank
    expect(grid?.cells.slice(0, 3)).toEqual([1, 2, 3]);
    expect(grid?.cells.length).toBe(35);
    expect(monthGrid("2026-10-05")?.cells.slice(0, 6)).toEqual([-3, -2, -1, 0, 1, 2]);
    expect(monthGrid("nope")).toBeNull();
  });

  it("marks the days of the month with up to three dots, and leaves other months out", () => {
    const grid = monthGrid("2026-11-14");
    const dates: UiBriefDate[] = [
      { date: "2026-11-14", kind: "booking", title: "Dinner", source: "email" },
      { date: "2026-11-14", kind: "package", title: "Desk", source: "tracking" },
      { date: "2026-11-14", kind: "bill", title: "Power", source: "email" },
      { date: "2026-11-14", kind: "travel", title: "Flight", source: "email" },
      { date: "2026-12-01", kind: "bill", title: "Rent", source: "email" },
    ];
    const marks = marksOf(dates, grid as NonNullable<typeof grid>);
    expect(marks.get(14)).toEqual(["booking", "package", "bill"]);
    expect(marks.size).toBe(1);
  });

  it("lists the dates from today on", () => {
    const dates: UiBriefDate[] = ["2026-11-10", "2026-11-14", "2026-11-20"].map((date) => ({ date, kind: "bill", title: date, source: "email" }));
    expect(upcoming(dates, "2026-11-14").map((d) => d.date)).toEqual(["2026-11-14", "2026-11-20"]);
  });

  it("writes weekdays and months in the person's language, in UTC", () => {
    expect(formatDate("2026-11-14", "en", { weekday: "long" })).toBe("Saturday");
    expect(formatDate("2026-11-14", "es", { weekday: "long" })).toBe("sábado");
    expect(formatDate("2026-11-14", "ko", { weekday: "long" })).toBe("토요일");
    expect(formatDate("2026-11-14", "en", { month: "long", year: "numeric" })).toBe("November 2026");
    expect(weekdayInitials("en")).toEqual(["S", "M", "T", "W", "T", "F", "S"]);
  });
});

describe("the hours of the strip", () => {
  it("calls the evening and the small hours night", () => {
    expect(isNightHour("6 pm")).toBe(true);
    expect(isNightHour("11 pm")).toBe(true);
    expect(isNightHour("5 am")).toBe(true);
    expect(isNightHour("12 pm")).toBe(false);
    expect(isNightHour("12 am")).toBe(true);
    expect(isNightHour("18:00")).toBe(true);
    expect(isNightHour("9:00")).toBe(false);
    expect(isNightHour("Now")).toBe(false);
  });
});
