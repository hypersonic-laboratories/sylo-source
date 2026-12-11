import { describe, expect, test } from "vitest";
import { clocksFrom } from "./clocks.ts";
import { badDates, scanScreens } from "./detect.ts";

const NOW = "2026-10-20T10:00";
const fixtures = [
  { y: 2029, m: 1, d: 5 },
  { y: 2026, m: 11, d: 17 },
  { m: 6, d: 14 },
];
const rules = (text: string, clock = NOW) => badDates(text, clock, fixtures).map((each) => `${each.rule}:${each.match}`);

describe("the dates the scan refuses", () => {
  test("day first, short or long, with or without a year", () => {
    expect(rules("Born 12 May 1990")).toEqual(["day-first:12 May"]);
    expect(rules("I renewed my gym card on 20 Oct")).toEqual(["day-first:20 Oct"]);
    expect(rules("It lapses on 3 February 2027")).toEqual(["day-first:3 February"]);
    expect(rules("the 3rd of March")).toEqual(["day-first:3rd of March"]);
    expect(rules("14 June each year")).toEqual(["day-first:14 June"]);
  });

  test("ISO and numeric dates", () => {
    expect(rules("Birthday 2026-10-20 [2]")).toEqual(["iso:2026-10-20"]);
    expect(rules("Since 2021-03")).toEqual(["iso:2021-03"]);
    expect(rules("Due 10/20/2026")).toEqual(["iso:10/20/2026"]);
  });

  test("a long month before a day", () => {
    expect(rules("Your anniversary is on June 14.")).toEqual(["long-month:June 14"]);
    expect(rules("lapses on February 3, 2027")).toEqual(["long-month:February 3"]);
    expect(rules("June 14th")).toEqual(["long-month:June 14th"]);
  });

  test("the year of the clock is never shown on a day", () => {
    expect(rules("Written by Sylo, Oct 20, 2026")).toEqual(["year-now:Oct 20, 2026"]);
    expect(rules("born on Apr 9, 2026")).toEqual(["year-now:Apr 9, 2026"]);
    expect(rules("Oct 20, 2026", "2027-03-15T10:00")).toEqual([]);
  });

  test("a day of another year than the clock's carries its year", () => {
    // Jan 5, 2029 is a known day: "Jan 5" alone hides its year, "Jan 5, 2028" has the wrong one
    expect(rules("My passport expires Jan 5")).toEqual(["year-missing:Jan 5"]);
    expect(rules("My passport expires Jan 5, 2028")).toEqual(["year-wrong:Jan 5, 2028"]);
    expect(rules("My passport expires Jan 5, 2029")).toEqual([]);
    // Nov 17, 2026 is this year's at the clock of 2026, and another year's at 2027's
    expect(rules("Dentist on Nov 17")).toEqual([]);
    expect(rules("Dentist on Nov 17", "2027-03-15T10:00")).toEqual(["year-missing:Nov 17"]);
    // a day each year reads without a year
    expect(rules("Your anniversary is Jun 14.")).toEqual([]);
  });

  test("the one right way, and what only looks like a date, pass", () => {
    expect(rules("Sat, Oct 17, 10:00 AM · 2 days ago · Today")).toEqual([]);
    expect(rules("May 12, 1990 (36)")).toEqual([]);
    expect(rules("Last noted Oct 20 · Jun 14 · Dec 2")).toEqual([]);
    expect(rules("5 decisions, 3 Marchers, version 2026-10-20.1, 12:30")).toEqual([]);
    expect(rules("October 2026")).toEqual([]);
    expect(rules("a 4-2026 plan, 2026")).toEqual([]);
    // a number and a month on two lines (a list of days, a day over its heading) are two things
    expect(rules("Oct 18\nOct 17\n14\nJune")).toEqual([]);
  });

  test("a no-break space between month and day is a space", () => {
    expect(rules("Oct 20, 2026")).toEqual(["year-now:Oct 20, 2026"]);
  });
});

describe("what a walk is held to", () => {
  const screen = (text: string, extra: object = {}) => ({ clock: NOW, size: "mobile", theme: "dark", screen: "Page Lena", text, labels: [], ...extra });

  test("each string is named once, with its screen", () => {
    const failures = scanScreens([screen("Born 12 May 1990. Born 12 May 1990."), screen("fine Oct 20", { screen: "Home" })], fixtures);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ rule: "day-first", match: "12 May", screen: "Page Lena", size: "mobile", theme: "dark" });
  });

  test("labels are read too, and a screen that could not be read fails", () => {
    const failures = scanScreens(
      [screen("ok", { labels: ["Birthday 2026-10-20"] }), screen("", { error: "no Facts segment", screen: "Home: Facts" })],
      fixtures,
    );
    expect(failures.map((each) => each.rule)).toEqual(["iso", "screen-unreadable"]);
  });
});

describe("the clocks", () => {
  test("today, three days on, nine days on, and the next year", () => {
    expect(clocksFrom("2026-10-20")).toEqual(["2026-10-20T10:00", "2026-10-23T10:00", "2026-10-29T10:00", "2027-03-15T10:00"]);
  });
});
