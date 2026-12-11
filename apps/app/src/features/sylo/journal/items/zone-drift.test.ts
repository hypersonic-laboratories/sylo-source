// A time label of something already made must not move as the clock goes by (the Azores bug: 11:52 PM, then 10:52 PM, then 9:52 PM on each visit).
import type { LiveLine } from "@sylo/protocol/client/journal-items";
import { afterEach, describe, expect, it } from "vitest";

import { dayClock } from "./view";
import { liveWhenWords } from "./words";
import { clockFor, clockIn, deviceOffset } from "./zone";

const HOUR = 3_600_000;
const was = process.env.TZ;
afterEach(() => {
  if (was === undefined) delete process.env.TZ;
  else process.env.TZ = was;
});

/** The wall clock "9:41 AM" a zone reads at an instant, from the platform's own tables (the truth the device clock has to match). */
const wall = (timeZone: string, at: number): string =>
  new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }).format(at).replace(/ /g, " ");
/** The instant at wall time h:m on a calendar date in a zone: try the offsets the zone has around then and keep the one it agrees with. */
const instant = (timeZone: string, y: number, mo: number, d: number, h: number, m: number): number => {
  for (let off = -14 * 60; off <= 14 * 60; off += 15) {
    const at = Date.UTC(y, mo - 1, d, h, m) - off * 60_000;
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
        .formatToParts(at)
        .map((p) => [p.type, p.value]),
    );
    if (Number(parts.year) === y && Number(parts.month) === mo && Number(parts.day) === d && Number(parts.hour) === h && Number(parts.minute) === m) return at;
  }
  throw new Error("no such wall time");
};
const line = (since: number): LiveLine => ({ group: "chat", line: "Talked", since, over: true });

const ZONES = ["Atlantic/Azores", "UTC", "America/Los_Angeles", "Asia/Seoul", "Asia/Kolkata", "Pacific/Auckland"] as const;
// the day the line was made on (the Journal's `today` while it was open), and how long after it the screen is read
const AFTER = [0, 5, 20, 59, 61, 125, 190, 600, 1500, 3000].map((m) => m * 60_000);

describe("a line's time label stays put as now moves on", () => {
  for (const zone of ZONES) {
    for (const [label, y, mo, d] of [
      ["winter", 2026, 11, 11],
      ["summer", 2026, 7, 11],
    ] as const) {
      it(`${zone}, a ${label} day: 11:52 PM stays 11:52 PM on every visit, and 1:30 AM too`, () => {
        process.env.TZ = zone;
        const day = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        for (const [h, m] of [
          [23, 52],
          [1, 30],
          [12, 0],
        ] as const) {
          const since = instant(zone, y, mo, d, h, m);
          const truth = wall(zone, since);
          for (const after of AFTER) {
            const clock = dayClock(day, [], day, since + after, [line(since)]);
            expect(liveWhenWords(line(since), clock), `${zone} ${truth} read ${after / 60_000} min later`).toBe(truth);
          }
        }
      });
    }
  }

  it("Azores, the shape the owner saw: three visits an hour apart read the same", () => {
    process.env.TZ = "Atlantic/Azores";
    const since = instant("Atlantic/Azores", 2026, 11, 11, 23, 52);
    expect(deviceOffset(since)).toBe(-60);
    const reads = [0, 28, 88, 188].map((m) => liveWhenWords(line(since), dayClock("2026-11-11", [], "2026-11-11", since + m * 60_000, [line(since)])));
    expect(reads).toEqual(["11:52 PM", "11:52 PM", "11:52 PM", "11:52 PM"]);
  });

  it("an item of the day reads the same however late it is read, on the device's own zone", () => {
    for (const zone of ZONES) {
      process.env.TZ = zone;
      const at = instant(zone, 2026, 11, 11, 22, 15);
      const item = { at } as never;
      const reads = AFTER.map((after) => clockIn(at, dayClock("2026-11-11", [item], "2026-11-11", at + after)));
      expect(new Set(reads), zone).toEqual(new Set([wall(zone, at)]));
    }
  });
});

describe("now is not evidence of the zone", () => {
  it("does not decide that the device is out of the person's zone when it is past the day's end", () => {
    process.env.TZ = "Atlantic/Azores";
    const since = instant("Atlantic/Azores", 2026, 11, 11, 23, 52);
    expect(clockFor("2026-11-11", [since], deviceOffset, since + 2 * HOUR)).toBe(deviceOffset);
  });

  it("still goes by now when nothing has been made, a traveller's Today with no items", () => {
    // the device is at UTC-5, the person's Nov 4 is at UTC+9: 20:00 UTC is Nov 5 05:00 for the person's clock, so a device reading Nov 4 15:00 is not on their day
    const now = Date.UTC(2026, 10, 4, 20);
    const clock = clockFor("2026-11-05", [], () => -300, now);
    expect(clock(now)).not.toBe(-300);
    expect(new Date(now + clock(now) * 60_000).toISOString().slice(0, 10)).toBe("2026-11-05");
  });

  it("narrows an inference the items made, as before", () => {
    const device = () => 600; // UTC+10
    const ats = [Date.UTC(2026, 10, 4, 22)];
    const without = clockFor("2026-11-04", ats, device);
    const now = Date.UTC(2026, 10, 5, 2);
    const withNow = clockFor("2026-11-04", ats, device, now);
    for (const clock of [without, withNow]) for (const at of [...ats]) expect(new Date(at + clock(at) * 60_000).toISOString().slice(0, 10)).toBe("2026-11-04");
    expect(new Date(now + withNow(now) * 60_000).toISOString().slice(0, 10)).toBe("2026-11-04");
  });
});
