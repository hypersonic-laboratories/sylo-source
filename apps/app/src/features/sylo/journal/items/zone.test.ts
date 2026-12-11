// The person's own clock for the hours of a day, learned from the day keys the wire gives (client protocol rule 246).
import { describe, expect, it } from "vitest";

import { type Clock, clockFor, clockIn, deviceOffset, hourIn, minuteIn } from "./zone";

const utc = (h: number, m = 0) => Date.UTC(2026, 10, 4, h, m);
const fixedAt =
  (offset: number): Clock =>
  () =>
    offset;

/** A device set to an IANA zone: its offset at each instant, daylight saving included. */
const zoneClock =
  (timeZone: string): Clock =>
  (at) => {
    const part =
      new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    const m = /GMT(?:([+-])(\d{2}):(\d{2}))?/.exec(part);
    return m?.[1] === undefined ? 0 : (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  };
const NY = zoneClock("America/New_York");
const ny = (y: number, mo: number, d: number, h: number, mi = 0) => {
  // the instant at wall time h:mi in New York on that date: try both offsets and keep the one the zone agrees with
  for (const off of [-240, -300]) {
    const at = Date.UTC(y, mo - 1, d, h, mi) - off * 60_000;
    if (NY(at) === off) return at;
  }
  throw new Error("no such time");
};
const words = (clock: Clock, ...ats: number[]) => ats.map((at) => clockIn(at, clock));

describe("the person's clock", () => {
  it("reads an instant in a zone's own hours", () => {
    expect(hourIn(utc(12), fixedAt(0))).toBe(12);
    expect(hourIn(utc(12), fixedAt(-300))).toBe(7);
    expect(hourIn(utc(23), fixedAt(120))).toBe(1);
    expect(minuteIn(utc(0, 30), fixedAt(-60))).toBe(23 * 60 + 30);
    expect(clockIn(utc(14, 5), fixedAt(0))).toBe("2:05 PM");
    expect(clockIn(utc(0, 0), fixedAt(0))).toBe("12:00 AM");
    expect(clockIn(utc(5, 45), fixedAt(330))).toBe("11:15 AM");
  });

  it("reads each item on the device's own clock when every item lands on its day that way (an ordinary day)", () => {
    // 9:00 and 14:00 in New York (UTC-5) on Nov 4
    const clock = clockFor("2026-11-04", [utc(14), utc(19)], fixedAt(-300));
    expect(words(clock, utc(14), utc(19))).toEqual(["9:00 AM", "2:00 PM"]);
    expect(clockFor("2026-11-04", [], fixedAt(-300))(0)).toBe(-300);
  });

  describe("on a daylight-saving change day, on a device in the person's zone", () => {
    it("fall back, 2026-11-01: 12:30 AM EDT and 9:00 AM EST each read as they were", () => {
      const ats = [ny(2026, 11, 1, 0, 30), ny(2026, 11, 1, 9)];
      expect(words(clockFor("2026-11-01", ats, NY), ...ats)).toEqual(["12:30 AM", "9:00 AM"]);
    });

    it("fall back with a late item in wire order, oldest first: 12:30 AM EDT, 9:00 AM EST, 11:00 PM EST", () => {
      const ats = [ny(2026, 11, 1, 0, 30), ny(2026, 11, 1, 9), ny(2026, 11, 1, 23)];
      expect(words(clockFor("2026-11-01", ats, NY), ...ats)).toEqual(["12:30 AM", "9:00 AM", "11:00 PM"]);
    });

    it("spring forward, 2026-03-08: 1:30 AM EST and 11:00 AM EDT each read as they were", () => {
      const ats = [ny(2026, 3, 8, 1, 30), ny(2026, 3, 8, 11)];
      expect(words(clockFor("2026-03-08", ats, NY), ...ats)).toEqual(["1:30 AM", "11:00 AM"]);
    });

    it("puts each item in its own hour and the whole day on the day", () => {
      const ats = [ny(2026, 11, 1, 0, 30), ny(2026, 11, 1, 9), ny(2026, 11, 1, 23)];
      const clock = clockFor("2026-11-01", ats, NY);
      expect(ats.map((at) => hourIn(at, clock))).toEqual([0, 9, 23]);
    });
  });

  it("reads the same on a real device zone, TZ=America/New_York, through deviceOffset", () => {
    const was = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const ats = [ny(2026, 3, 8, 1, 30), ny(2026, 3, 8, 11)];
      const clock = clockFor("2026-03-08", ats);
      expect(clock).toBe(deviceOffset);
      expect(words(clock, ...ats)).toEqual(["1:30 AM", "11:00 AM"]);
      const fall = [ny(2026, 11, 1, 0, 30), ny(2026, 11, 1, 9)];
      expect(words(clockFor("2026-11-01", fall), ...fall)).toEqual(["12:30 AM", "9:00 AM"]);
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  });

  describe("for a traveller, the device in another zone than the person's", () => {
    const LA = zoneClock("America/Los_Angeles");

    it("learns the person's zone from the day an instant belongs to", () => {
      // the device is in New York; the person's Nov 3 held the items made at 20:00 UTC and 06:59 UTC the next morning (12:00 and 22:59 in Los Angeles)
      const day = "2026-11-03";
      const ats = [Date.UTC(2026, 10, 3, 20), Date.UTC(2026, 10, 4, 6, 59)];
      const clock = clockFor(day, ats, NY);
      for (const at of ats) expect(new Date(at + clock(at) * 60_000).toISOString().slice(0, 10)).toBe(day);
      expect(clock).not.toBe(NY);
      // the device's own clock would have put the second one on the next day
      expect(new Date((ats[1] ?? 0) + NY(ats[1] ?? 0) * 60_000).toISOString().slice(0, 10)).not.toBe(day);
    });

    it("prefers a whole hour of offset to an odd quarter hour when one fits", () => {
      const day = "2026-11-03";
      const ats = [Date.UTC(2026, 10, 3, 20), Date.UTC(2026, 10, 4, 6, 59)];
      const clock = clockFor(day, ats, NY);
      expect(Math.abs(clock(ats[0] ?? 0) % 60)).toBe(0);
    });

    it("keeps the device's own clock while it still fits, one item on a travel day", () => {
      // 9:00 AM in Los Angeles on Nov 3, read from a device in New York: 12:00 PM there is still Nov 3, so it fits
      const at = Date.UTC(2026, 10, 3, 17);
      expect(clockFor("2026-11-03", [at], NY)).toBe(NY);
      expect(LA(at)).toBe(-480);
    });

    it("lands every instant on its own day, and on a quarter hour, when it has to move off the device's offset", () => {
      const day = "2026-11-04";
      // an item at 22:00 UTC and one at 03:00 UTC the next day, both on Nov 4 for the person: they are at UTC-5 to UTC-3
      const ats = [Date.UTC(2026, 10, 4, 22), Date.UTC(2026, 10, 5, 3)];
      const clock = clockFor(day, ats, fixedAt(600)); // device at UTC+10
      for (const at of ats) expect(new Date(at + clock(at) * 60_000).toISOString().slice(0, 10)).toBe(day);
      expect(clock(0) % 15 === 0).toBe(true);
      expect(clock(0)).toBeLessThan(600);
    });
  });

  it("falls back to the device's when the instants fit no zone", () => {
    const device = fixedAt(60);
    expect(clockFor("2026-11-04", [Date.UTC(2026, 10, 1), Date.UTC(2026, 10, 9)], device)).toBe(device);
  });

  it("hands the same function for the same fixed offset, so a screen keeping it does not redraw", () => {
    const ats = [Date.UTC(2026, 10, 4, 22), Date.UTC(2026, 10, 5, 3)];
    expect(clockFor("2026-11-04", ats, fixedAt(600))).toBe(clockFor("2026-11-04", ats, fixedAt(600)));
  });
});
