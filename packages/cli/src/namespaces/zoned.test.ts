import { describe, expect, test } from "vitest";
import { addDays, dayOf, dayText, dayWords, instantOf, wallOf, wallTime, zoneReader } from "./zoned.ts";

const LISBON = zoneReader("Europe/Lisbon");
const NEW_YORK = zoneReader("America/New_York");

describe("a wall-clock time in a zone", () => {
  test("is the instant a clock there shows it, either side of a change of offset", () => {
    expect(new Date(instantOf({ year: 2026, month: 10, day: 14, hour: 9, minute: 30 }, LISBON)).toISOString()).toBe("2026-10-14T08:30:00.000Z");
    expect(new Date(instantOf({ year: 2026, month: 12, day: 1, hour: 9, minute: 30 }, LISBON)).toISOString()).toBe("2026-12-01T09:30:00.000Z");
    expect(new Date(instantOf({ year: 2026, month: 10, day: 14, hour: 9, minute: 30 }, NEW_YORK)).toISOString()).toBe("2026-10-14T13:30:00.000Z");
  });

  test("takes a doubled reading as its first, and a skipped one an hour on", () => {
    // Lisbon's clocks go back from 02:00 to 01:00 on 25 October 2026, and forward from 01:00 to 02:00 on 29 March 2026.
    expect(new Date(instantOf({ year: 2026, month: 10, day: 25, hour: 1, minute: 30 }, LISBON)).toISOString()).toBe("2026-10-25T00:30:00.000Z");
    expect(new Date(instantOf({ year: 2026, month: 3, day: 29, hour: 1, minute: 30 }, LISBON)).toISOString()).toBe("2026-03-29T01:30:00.000Z");
  });

  test("reads back as it was written", () => {
    const wall = { year: 2026, month: 7, day: 4, hour: 23, minute: 5 };
    expect(wallTime(instantOf(wall, NEW_YORK), NEW_YORK)).toEqual(wall);
  });

  test("is parsed only when it is a real day and time", () => {
    expect(wallOf("2026-10-14T09:30")).toEqual({ year: 2026, month: 10, day: 14, hour: 9, minute: 30 });
    expect(dayOf("2026-02-28")).toEqual({ year: 2026, month: 2, day: 28, hour: 0, minute: 0 });
    for (const text of ["2026-02-30T09:30", "2026-10-14T24:00", "2026-10-14 09:30", "2026-10-14T9:30", "1969-12-31T23:00"]) {
      expect(wallOf(text), text).toBeUndefined();
    }
    expect(dayOf("2026-13-01")).toBeUndefined();
  });

  test("moves by days across a month and a year", () => {
    expect(addDays({ year: 2026, month: 12, day: 31, hour: 0, minute: 0 }, 1)).toEqual({ year: 2027, month: 1, day: 1, hour: 0, minute: 0 });
    expect(dayText({ year: 2026, month: 10, day: 14 }, false)).toBe("Wed 14 Oct");
    expect(dayText({ year: 2026, month: 10, day: 14 }, true)).toBe("Wed 14 Oct 2026");
  });

  test("names a day in full, weekday and year included, for the model to say as written", () => {
    expect(dayWords({ year: 2026, month: 11, day: 30 })).toBe("Monday 30 November 2026");
    expect(dayWords({ year: 2027, month: 1, day: 1 })).toBe("Friday 1 January 2027");
    expect(dayWords({ year: 2028, month: 2, day: 29 })).toBe("Tuesday 29 February 2028");
  });

  test("refuses a zone the runtime doesn't know, in our own words", () => {
    expect(() => zoneReader("Mars/Olympus")).toThrow(expect.objectContaining({ error: expect.objectContaining({ code: "invalid_flag_value" }) }));
  });
});
