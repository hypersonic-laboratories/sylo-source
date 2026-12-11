// What finding occurrences costs, and that bounding the scan changes no answer. The rules themselves are checked against the key release
// spec's vectors (packages/vectors); here the scan is compared with a plain one that looks at every day it might need, across zones whose
// clocks move, and the work an alarm asks of a routine is counted in instants formatted, which doesn't depend on how busy the machine is.
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkSchedule, dueCheck, EARLY_MS, LATE_MS, occurrences, type Schedule } from "./schedule.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 9, 21, 9, 0, 30);

/** Every listed time on every listed day of a span that holds `count` of them, as the module once found them all: the answer to compare with. */
function plainly(schedule: Schedule, from: number, count: number): number[] {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: schedule.tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  const wallOf = (at: number): number => {
    const parts = Object.fromEntries(format.formatToParts(new Date(at)).map((part) => [part.type, Number(part.value)]));
    return Date.UTC(parts.year ?? 0, (parts.month ?? 1) - 1, parts.day ?? 1, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0);
  };
  const offset = (at: number): number => wallOf(at) - Math.floor(at / 1000) * 1000;
  const instant = (wall: number): number => {
    const before = offset(wall - DAY_MS);
    const candidates = [wall - before, wall - offset(wall + DAY_MS)].filter((time) => offset(time) === wall - time);
    return candidates.length > 0 ? Math.min(...candidates) : wall - before;
  };
  const start = Math.floor(wallOf(from) / DAY_MS) * DAY_MS - DAY_MS;
  const days = new Set(schedule.days ?? [1, 2, 3, 4, 5, 6, 7]);
  const found = new Set<number>();
  for (let index = 0; index < 7 * count + 4; index += 1) {
    const day = new Date(start + index * DAY_MS);
    if (days.has(day.getUTCDay() === 0 ? 7 : day.getUTCDay())) {
      for (const minutes of schedule.at) {
        found.add(instant(day.getTime() + minutes * 60_000));
      }
    }
  }
  return [...found]
    .filter((time) => time >= from)
    .sort((a, b) => a - b)
    .slice(0, count);
}

/** How many instants `work` formats in a zone: the cost of finding occurrences. */
function formatted(work: () => void): number {
  const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
  work();
  const calls = spy.mock.calls.length;
  spy.mockRestore();
  return calls;
}

/** What `RoutineDesk.due()` asks of the module for one routine whose occurrence came due: its window's occurrences, the check, the next one. */
function dueWork(schedule: Schedule, now: number): void {
  const from = now - LATE_MS;
  const latest = occurrences(schedule, from, 64, now + EARLY_MS).at(-1);
  if (latest !== undefined) {
    dueCheck({ schedule, nbf: 0, since: 0, occurrence: latest, now });
  }
  occurrences(schedule, (latest ?? from) + 1, 1);
}

describe("occurrences", () => {
  const schedules: Schedule[] = [
    { tz: "Europe/Lisbon", at: [420] },
    { tz: "Europe/Lisbon", at: [0, 60, 90, 150, 1439], days: [1, 3, 5] },
    { tz: "America/New_York", at: [30, 90, 150, 600], days: [7] },
    { tz: "Australia/Lord_Howe", at: [90, 120, 135] },
    { tz: "Asia/Kolkata", at: Array.from({ length: 48 }, (_, i) => i * 30) },
    { tz: "Pacific/Apia", at: [0, 720], days: [5, 6] },
    { tz: "UTC", at: [1, 2, 3], days: [2] },
  ];
  // Around both of a year's clock changes in each hemisphere, and Samoa's day that never was (30 December 2011).
  const froms = [
    Date.UTC(2026, 2, 28, 23, 0),
    Date.UTC(2026, 2, 8, 6, 0),
    Date.UTC(2026, 9, 25, 0, 30),
    Date.UTC(2026, 10, 1, 5, 0),
    Date.UTC(2026, 3, 4, 14, 0),
    Date.UTC(2011, 11, 28, 0, 0),
    NOW,
  ];

  it("finds what a scan of every day it might need finds, for any count", () => {
    for (const schedule of schedules) {
      for (const from of froms) {
        // The plain scan looks at 7 days for each occurrence asked for: a few say as much as many, and one 64 where a week holds one day.
        for (const count of schedule.days?.length === 1 ? [1, 3, 64] : [1, 3, 10]) {
          expect(occurrences(schedule, from, count), `${schedule.tz} ${from} ${count}`).toEqual(plainly(schedule, from, count));
        }
      }
    }
  });

  it("with an end, finds those at or before it alone", () => {
    for (const schedule of schedules) {
      for (const from of froms) {
        const first = plainly(schedule, from, 16);
        for (const span of [0, 60_000, 2 * 3_600_000, LATE_MS + EARLY_MS, 3 * DAY_MS]) {
          const until = from + span;
          expect(occurrences(schedule, from, 16, until), `${schedule.tz} ${from} ${span}`).toEqual(first.filter((time) => time <= until));
        }
      }
    }
  });

  it("formats few instants for what an alarm asks of a routine, however many times a day it runs", () => {
    const busy: Schedule = { tz: "Europe/Lisbon", at: Array.from({ length: 48 }, (_, i) => i * 30) };
    const daily: Schedule = { tz: "Europe/Lisbon", at: [540] };
    const weekly: Schedule = { tz: "America/New_York", at: [540], days: [3] };
    // A scan of 64 occurrences' worth of days formatted about 91,000 instants for the busy one.
    for (const schedule of [busy, daily, weekly]) {
      expect(
        formatted(() => dueWork(schedule, NOW)),
        `${schedule.at.length} a day`,
      ).toBeLessThan(1000);
    }
  });
});

describe("dates of the month", () => {
  const local = (tz: string, at: number): string =>
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .format(at)
      .replace(",", "");

  it("takes dates alone, 1 to 31 increasing and then the last day, with at least one", () => {
    const ok = (dates: unknown, extra: object = {}): boolean => checkSchedule({ tz: "UTC", at: [540], dates, ...extra }).ok;
    expect(ok([1])).toBe(true);
    expect(ok([1, 15, 31, -1])).toBe(true);
    expect(ok([-1])).toBe(true);
    expect(ok(Array.from({ length: 31 }, (_, i) => i + 1).concat(-1))).toBe(true);
    for (const bad of [[], [0], [32], [-2], [-1, 1], [2, 1], [1, 1], [1, -1, -1], [1.5], ["1"], "1", null, Array.from({ length: 33 }, (_, i) => i + 1)]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false);
    }
    // Weekdays and dates together say two things: neither is chosen over the other.
    expect(ok([1], { days: [1] })).toBe(false);
  });

  it("gives the first of every month, skipping none", () => {
    const schedule: Schedule = { tz: "Europe/Lisbon", at: [540], dates: [1] };
    const found = occurrences(schedule, Date.UTC(2026, 10, 1, 12, 0), 4);
    expect(found.map((at) => local("Europe/Lisbon", at))).toEqual(["2026-12-01 09:00", "2027-01-01 09:00", "2027-02-01 09:00", "2027-03-01 09:00"]);
  });

  it("gives the last day of each month, February's included, and nothing for a date a month does not have", () => {
    const last = occurrences({ tz: "UTC", at: [60], dates: [-1] }, Date.UTC(2027, 0, 1), 4);
    expect(last.map((at) => new Date(at).toISOString().slice(0, 16))).toEqual(["2027-01-31T01:00", "2027-02-28T01:00", "2027-03-31T01:00", "2027-04-30T01:00"]);
    expect(new Date(occurrences({ tz: "UTC", at: [60], dates: [-1] }, Date.UTC(2028, 1, 1), 1)[0] ?? 0).toISOString().slice(0, 10)).toBe("2028-02-29");
    const thirty = occurrences({ tz: "UTC", at: [60], dates: [31] }, Date.UTC(2027, 0, 1), 4);
    expect(thirty.map((at) => new Date(at).toISOString().slice(0, 10))).toEqual(["2027-01-31", "2027-03-31", "2027-05-31", "2027-07-31"]);
  });

  it("gives several dates and times in order, in the zone", () => {
    const schedule: Schedule = { tz: "America/New_York", at: [480, 1200], dates: [1, 15, -1] };
    const found = occurrences(schedule, Date.UTC(2026, 9, 31, 12, 0), 5);
    expect(found.map((at) => local("America/New_York", at))).toEqual([
      "2026-10-31 08:00",
      "2026-10-31 20:00",
      "2026-11-01 08:00",
      "2026-11-01 20:00",
      "2026-11-15 08:00",
    ]);
  });

  it("is within 62 days of any time, however few dates it names", () => {
    for (const dates of [[31], [30], [29], [-1], [1]]) {
      const schedule: Schedule = { tz: "Pacific/Apia", at: [0], dates };
      for (let day = 0; day < 800; day += 7) {
        const from = Date.UTC(2026, 0, 1) + day * DAY_MS;
        const [next] = occurrences(schedule, from, 1);
        expect(next, JSON.stringify(dates)).toBeDefined();
        expect((next ?? 0) - from, `${JSON.stringify(dates)} ${day}`).toBeLessThanOrEqual(62 * DAY_MS);
      }
    }
  });

  it("serves a monthly occurrence by the due check like any other", () => {
    const schedule: Schedule = { tz: "UTC", at: [540], dates: [1] };
    const occurrence = Date.UTC(2026, 11, 1, 9, 0);
    expect(dueCheck({ schedule, nbf: 0, since: 0, occurrence, now: occurrence + 1000 }).ok).toBe(true);
    expect(dueCheck({ schedule, nbf: 0, since: 0, occurrence: Date.UTC(2026, 11, 2, 9, 0), now: Date.UTC(2026, 11, 2, 9, 0) })).toEqual({
      ok: false,
      code: "not_an_occurrence",
    });
  });
});
