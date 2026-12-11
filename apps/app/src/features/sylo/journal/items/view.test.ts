// What each range draws: a day by hours, a week and a month by days, a year by months, from what the store holds.

import type { JournalItemWire, LiveLine } from "@sylo/protocol/client/journal-items";
import { describe, expect, it } from "vitest";

import { totalOf } from "./groups";
import type { DayData, PeriodData } from "./types";
import {
  appTotals,
  bodyOf,
  bucketLabel,
  countsByDay,
  goingLine,
  goingLines,
  hourBuckets,
  newestFirst,
  overLines,
  spanBuckets,
  thingsIn,
  thingsWords,
  totalsOf,
} from "./view";

const at = (h: number, m = 0) => new Date(2026, 10, 4, h, m).getTime();
const item = (n: number, hour: number, app?: string): JournalItemWire => ({
  id: `i${n}`,
  day: "2026-11-04",
  at: at(hour),
  updatedAt: at(hour),
  ask: `Ask ${n}`,
  state: "done",
  n: 1,
  ...(app === undefined ? {} : { source: { app: app as "tasks", by: "person" } }),
});

const period = (kind: PeriodData["kind"], key: string, days: [string, Partial<Record<"chat" | "tasks" | "app", number>>][]): PeriodData => ({
  kind,
  key,
  state: "none",
  days: days.map(([day, groups]) => ({ day, count: Object.values(groups).reduce((a, b) => a + (b ?? 0), 0), groups })),
  parts: [],
  at: 0,
});

describe("what a range draws", () => {
  it("draws a day by its hours, with the hours not yet come marked on Today", () => {
    const buckets = hourBuckets([item(1, 9), item(2, 9, "tasks"), item(3, 14)], "2026-11-04", "2026-11-04", at(10, 30));
    expect(buckets).toHaveLength(24);
    expect(buckets[9]?.counts).toEqual({ chat: 1, tasks: 1 });
    expect(buckets[14]?.future).toBe(true);
    expect(buckets[10]?.future).toBeUndefined();
    expect(buckets.filter((b) => b.label).map((b) => b.label)).toEqual(["12 AM", "6 AM", "12 PM", "6 PM"]);
    expect(hourBuckets([], "2026-11-03", "2026-11-04", at(10, 30)).some((b) => b.future)).toBe(false);
  });

  it("draws a week by its days, Monday first, and a month by its days", () => {
    const week = period("week", "2026-11-02", [
      ["2026-11-02", { chat: 2 }],
      ["2026-11-03", { tasks: 3 }],
    ]);
    const days = spanBuckets("week", "2026-11-04", week, "2026-11-04");
    expect(days.map((b) => b.label)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(totalOf(days[1]?.counts ?? {})).toBe(3);
    expect(days.filter((b) => b.future).map((b) => b.day)).toEqual(["2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08"]);
    const month = spanBuckets("month", "2026-11-04", week, "2026-11-04");
    expect(month).toHaveLength(30);
    expect(month.filter((b) => b.label).map((b) => b.label)).toEqual(["1", "8", "15", "22", "29"]);
  });

  it("draws a year by its months, each the sum of its days", () => {
    const year = period("year", "2026", [
      ["2026-01-20", { chat: 2 }],
      ["2026-01-21", { chat: 1, app: 4 }],
      ["2026-03-02", { tasks: 1 }],
    ]);
    const months = spanBuckets("year", "2026-06-01", year, "2026-11-04");
    expect(months).toHaveLength(12);
    expect(months[0]?.counts).toEqual({ chat: 3, app: 4 });
    expect(months[2]?.month).toBe("2026-03");
    // the axis says the month's number, never a letter (J, F, M, A, M, J, J, A, S, O, N, D repeat and read as nothing in another language)
    expect(months.map((b) => b.label)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"]);
    // the words for a screen reader still name the month
    expect(months[2]?.sub).toBe("March");
    expect(months[11]?.future).toBe(true);
    expect(totalOf(totalsOf(months))).toBe(8);
    expect(countsByDay(year).get("2026-03-02")).toEqual({ tasks: 1 });
    expect(countsByDay(undefined).size).toBe(0);
  });

  it("says a bar to a screen reader, and one thing in the singular", () => {
    const [bar] = spanBuckets("week", "2026-11-04", period("week", "2026-11-02", [["2026-11-02", { chat: 1 }]]), "2026-11-04");
    expect(bar && bucketLabel(bar)).toBe("Mon Nov 2: 1 thing");
    expect(thingsWords(0)).toBe("0 things");
    expect(thingsWords(12)).toBe("12 things");
  });

  it("lists a day newest first and says what is going from the work's own titles", () => {
    const day: DayData = {
      day: "2026-11-04",
      items: [item(1, 8), item(2, 9)],
      more: false,
      live: [{ group: "tasks", line: "Comparing baggage fees", since: 1 }],
      at: 0,
    };
    expect(newestFirst(day).map((i) => i.id)).toEqual(["i2", "i1"]);
    expect(newestFirst(undefined)).toEqual([]);
    expect(goingLine(day)).toBe("Comparing baggage fees");
    expect(goingLine({ ...day, live: [...day.live, { group: "remote", line: "Fix the crash", since: 2 }] })).toBe("Comparing baggage fees, and 1 more going");
    expect(goingLine({ ...day, live: [] })).toBeUndefined();
  });
});

// Today's conversations whose turn is over (capability `journal_today`) are things of the day, not things going.
describe("what Today counts of its conversations", () => {
  const over = (hour: number, minute = 0, group: LiveLine["group"] = "chat"): LiveLine => ({
    group,
    line: `Talk at ${hour}`,
    since: at(hour, minute),
    over: true,
  });
  const going: LiveLine = { group: "chat", line: "Planning", since: at(10) };
  const day = (live: LiveLine[], items: JournalItemWire[] = []): DayData => ({ day: "2026-11-04", items, more: false, live, at: 0 });

  it("counts the over lines with the items, and only the lines without over as going", () => {
    const today = day([going, over(8), over(9)], [item(1, 7)]);
    expect(thingsIn(today)).toBe(3);
    expect(goingLines(today)).toEqual([going]);
    expect(overLines(today).map((line) => line.line)).toEqual(["Talk at 8", "Talk at 9"]);
    // "3 things" beside a list of lines, never "0 things"
    expect(thingsIn(day([over(8)]))).toBe(1);
    expect(thingsIn(day([going]))).toBe(0);
    expect(thingsIn(undefined)).toBe(0);
  });

  it("says what is going from the lines without over alone", () => {
    expect(goingLine(day([over(8)]))).toBeUndefined();
    expect(goingLine(day([over(8), going]))).toBe("Planning");
    expect(goingLine(day([over(8), going, { ...going, line: "Second", since: at(11) }]))).toBe("Planning, and 1 more going");
  });

  it("puts an over line in the bar of the hour of its last message, in its group, so the bars are not empty beside the lines", () => {
    const lines = [over(9, 59), over(9, 5, "tasks"), over(15)];
    const buckets = hourBuckets([item(1, 9)], "2026-11-04", "2026-11-04", at(16, 30), lines);
    expect(buckets[9]?.counts).toEqual({ chat: 2, tasks: 1 });
    expect(buckets[15]?.counts).toEqual({ chat: 1 });
    expect(buckets[8]?.counts).toEqual({});
    expect(totalOf(totalsOf(buckets))).toBe(4);
    // without them the bars are as they were
    expect(totalOf(totalsOf(hourBuckets([item(1, 9)], "2026-11-04", "2026-11-04", at(16, 30))))).toBe(1);
  });

  it("sits a lone over line in its own hour only", () => {
    const buckets = hourBuckets([], "2026-11-04", "2026-11-04", at(16, 30), [over(9, 30)]);
    expect(buckets.filter((b) => totalOf(b.counts) > 0).map((b) => b.hour)).toEqual([9]);
  });
});

describe("what the Apps group holds by app", () => {
  const withApps = (kind: PeriodData["kind"]): PeriodData => ({
    kind,
    key: kind === "year" ? "2026" : "2026-11-02",
    state: "ready",
    days: [
      { day: "2026-11-02", count: 4, groups: { app: 4 }, ...(kind === "year" ? {} : { apps: { "a-expenses": 3, "a-trips": 1 } }) },
      { day: "2026-11-03", count: 2, groups: { app: 2 }, ...(kind === "year" ? {} : { apps: { "a-expenses": 2 } }) },
    ],
    parts: kind === "year" ? [{ kind: "month", key: "2026-11", count: 6, groups: { app: 6 }, apps: { "a-expenses": 5, "a-trips": 1 } }] : [],
    at: 0,
  });

  it("reads a day from its items", () => {
    const day: DayData = {
      day: "2026-11-04",
      items: [item(1, 9, "a-expenses"), item(2, 10, "a-expenses"), item(3, 11, "tasks"), item(4, 12)],
      more: false,
      live: [],
      at: 0,
    };
    expect(appTotals("day", day, undefined)).toEqual({ "a-expenses": 2 });
    expect(appTotals("day", undefined, undefined)).toEqual({});
  });

  it("adds a week's and a month's days, and reads a year from its months because its days carry no apps", () => {
    expect(appTotals("week", undefined, withApps("week"))).toEqual({ "a-expenses": 5, "a-trips": 1 });
    expect(appTotals("month", undefined, withApps("month"))).toEqual({ "a-expenses": 5, "a-trips": 1 });
    expect(appTotals("year", undefined, withApps("year"))).toEqual({ "a-expenses": 5, "a-trips": 1 });
    // a Sylo that names no apps leaves the legend as the groups alone
    expect(appTotals("week", undefined, { ...withApps("week"), days: [{ day: "2026-11-02", count: 1, groups: { app: 1 } }] })).toEqual({});
  });
});

describe("what the Journal's body shows, and whether its controls stay", () => {
  const idle = { opened: false, allEmpty: false, held: false, failed: false, loading: false, first: false };

  it("keeps the range control and the period bar on a span that failed, so the person steps on", () => {
    expect(bodyOf({ ...idle, failed: true })).toEqual({ kind: "failed", controls: true });
    // also the very first span of a Journal that has read nothing else
    expect(bodyOf({ ...idle, failed: true, first: true })).toEqual({ kind: "failed", controls: true });
  });

  it("keeps them on a span that is still on its way, except the very first read, which has nothing to step from", () => {
    expect(bodyOf({ ...idle, loading: true })).toEqual({ kind: "loading", controls: true });
    expect(bodyOf({ ...idle, loading: true, first: true })).toEqual({ kind: "loading-first", controls: false });
  });

  it("shows a span that is held, whatever a later refresh did, with its controls", () => {
    expect(bodyOf({ ...idle, held: true })).toEqual({ kind: "span", controls: true });
    expect(bodyOf({ ...idle, held: true, failed: true })).toEqual({ kind: "span", controls: true });
    expect(bodyOf({ ...idle, held: true, loading: true })).toEqual({ kind: "span", controls: true });
  });

  it("shows an opened record and a Journal that holds nothing at all without them", () => {
    expect(bodyOf({ ...idle, opened: true, held: true })).toEqual({ kind: "record", controls: false });
    expect(bodyOf({ ...idle, allEmpty: true, held: true })).toEqual({ kind: "empty", controls: false });
  });
});
