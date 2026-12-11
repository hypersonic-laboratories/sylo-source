import { describe, expect, it } from "vitest";
import { NIGHT_SPREAD_MS, nextNight, nightJitterMs } from "./mepedia-desk.ts";

const at = (iso: string): number => Date.parse(iso);

describe("the night's update time", () => {
  it("is 04:00 UTC with no zone, today if it is still ahead and tomorrow if it is not", () => {
    expect(nextNight(at("2026-10-28T01:00:00Z"), undefined)).toBe(at("2026-10-28T04:00:00Z"));
    expect(nextNight(at("2026-10-28T04:00:00Z"), undefined)).toBe(at("2026-10-29T04:00:00Z"));
    expect(nextNight(at("2026-10-28T20:00:00Z"), "Not/AZone")).toBe(at("2026-10-29T04:00:00Z"));
  });

  it("is 04:00 on the person's wall clock", () => {
    // Los Angeles is UTC-7 until the first Sunday of November, UTC-8 after
    expect(nextNight(at("2026-10-28T20:00:00Z"), "America/Los_Angeles")).toBe(at("2026-10-29T11:00:00Z"));
    expect(nextNight(at("2026-11-02T20:00:00Z"), "America/Los_Angeles")).toBe(at("2026-11-03T12:00:00Z"));
    // Seoul is UTC+9
    expect(nextNight(at("2026-10-28T20:00:00Z"), "Asia/Seoul")).toBe(at("2026-10-28T19:00:00Z") + 24 * 60 * 60_000 - 0);
  });

  it("holds across the clock change in the zone", () => {
    // the night of the change in Los Angeles (2026-11-01): 04:00 PST is 12:00 UTC
    expect(nextNight(at("2026-11-01T08:00:00Z"), "America/Los_Angeles")).toBe(at("2026-11-01T12:00:00Z"));
  });

  it("is always ahead and within a day and a few hours", () => {
    for (const zone of ["Asia/Kolkata", "Pacific/Auckland", "Europe/London", undefined]) {
      for (let hour = 0; hour < 24; hour += 5) {
        const now = at("2026-10-28T00:00:00Z") + hour * 3_600_000;
        const next = nextNight(now, zone);
        expect(next).toBeGreaterThan(now);
        expect(next - now).toBeLessThanOrEqual(25 * 3_600_000);
      }
    }
  });
});

describe("the spread of the night's update", () => {
  it("is a stable offset under an hour for a person, different between people", () => {
    const ids = Array.from({ length: 200 }, (_, n) => `person-${n}-${n * 7919}`);
    const offsets = ids.map(nightJitterMs);
    for (const offset of offsets) {
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(NIGHT_SPREAD_MS);
    }
    expect(nightJitterMs(ids[0] ?? "")).toBe(nightJitterMs(ids[0] ?? ""));
    // spread over the hour, not clumped: the quarters of it all hold people
    const quarters = new Set(offsets.map((offset) => Math.floor(offset / (NIGHT_SPREAD_MS / 4))));
    expect(quarters.size).toBe(4);
  });

  it("puts the night off for a person with a zone and for one with none, and never behind or at now", () => {
    const jitter = 17 * 60_000;
    expect(nextNight(at("2026-10-28T01:00:00Z"), undefined, jitter)).toBe(at("2026-10-28T04:17:00Z"));
    expect(nextNight(at("2026-10-28T04:30:00Z"), undefined, jitter)).toBe(at("2026-10-29T04:17:00Z"));
    expect(nextNight(at("2026-10-28T20:00:00Z"), "America/Los_Angeles", jitter)).toBe(at("2026-10-29T11:17:00Z"));
    // an update run at 04:20 (inside the spread) is followed by tomorrow's, not by today's again
    expect(nextNight(at("2026-10-28T04:20:00Z"), undefined, jitter)).toBe(at("2026-10-29T04:17:00Z"));
  });
});
