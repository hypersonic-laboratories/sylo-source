// The time zone data a routine's occurrences are decided with: the runtime's own (workerd's ICU), which changes only with the runtime. Zones whose
// rules changed lately are read at instants the older data gets wrong, so a runtime update shows here what it brought or lost. It reads the workerd
// the lockfile pins, which a Sylo on a computer or a server of one's own runs too; the one Cloudflare runs in the cloud may be newer.
import { occurrences } from "@sylo/protocol/keyrelease/schedule";
import { describe, expect, it } from "vitest";
import { HOUR, MINUTE } from "./test-backend.ts";

/** How far the zone's clock is ahead of UTC at `instant`, in minutes. */
function offsetMinutes(tz: string, instant: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(instant);
  const part = (type: string): number => Number(parts.find((entry) => entry.type === type)?.value);
  return (Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute")) - instant) / MINUTE;
}

describe("the runtime's time zone data", () => {
  // Each: the tz database release that brought the change, the zone, an instant the data before it gets wrong, and the offset in force then.
  it.each([
    ["2022f", "America/Mexico_City", Date.UTC(2026, 6, 1), -6 * 60],
    ["2023b", "America/Nuuk", Date.UTC(2026, 0, 15), -2 * 60],
    ["2024a", "Asia/Almaty", Date.UTC(2026, 0, 15), 5 * 60],
    ["2024b", "America/Asuncion", Date.UTC(2026, 6, 1), -3 * 60],
    ["2025b", "America/Coyhaique", Date.UTC(2026, 6, 1), -3 * 60],
  ])("has the change of %s to %s", (_release, tz, instant, offset) => {
    expect(offsetMinutes(tz, instant)).toBe(offset);
  });

  // The pinned runtime's data is 2025c, so these are an hour wrong in it today, and a routine there runs an hour off its time. Each fails as
  // expected until a runtime update brings its release; then this test goes red, and the row moves up to the list above.
  it.fails.each([
    ["2026b", "America/Vancouver", Date.UTC(2027, 0, 15), -7 * 60],
    ["2026c", "America/Edmonton", Date.UTC(2027, 0, 15), -6 * 60],
    ["2026c", "Africa/Casablanca", Date.UTC(2027, 0, 15), 0],
    ["2026d", "America/Inuvik", Date.UTC(2027, 0, 15), -6 * 60],
    ["2026e", "America/Winnipeg", Date.UTC(2027, 0, 15), -5 * 60],
    ["2026f", "America/Havana", Date.UTC(2027, 0, 15), -4 * 60],
  ])("lacks the change of %s to %s", (_release, tz, instant, offset) => {
    expect(offsetMinutes(tz, instant)).toBe(offset);
  });

  it("still moves the clocks of the zones that keep summer time", () => {
    expect([offsetMinutes("Europe/Madrid", Date.UTC(2026, 0, 15)), offsetMinutes("Europe/Madrid", Date.UTC(2026, 6, 1))]).toEqual([60, 120]);
    expect([offsetMinutes("America/New_York", Date.UTC(2026, 0, 15)), offsetMinutes("America/New_York", Date.UTC(2026, 6, 1))]).toEqual([-300, -240]);
  });

  it("puts a routine's morning at the instant the zone's present rules give", () => {
    const from = Date.UTC(2026, 6, 1);
    // 08:00 in Asunción is 11:00 UTC all year; the rules before 2024b made it noon in July.
    expect(occurrences({ tz: "America/Asuncion", at: [8 * 60] }, from, 1)).toEqual([from + 11 * HOUR]);
    expect(occurrences({ tz: "Asia/Almaty", at: [8 * 60] }, from, 1)).toEqual([from + 3 * HOUR]);
  });
});
