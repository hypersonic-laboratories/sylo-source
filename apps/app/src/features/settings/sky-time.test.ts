import { describe, expect, it } from "vitest";

import { dateAt, nowMinutes, snapMinutes } from "./sky-time";

describe("the time-of-day slider's hours", () => {
  it("moves in quarter hours, within the day", () => {
    expect(snapMinutes(0)).toBe(0);
    expect(snapMinutes(7)).toBe(0);
    expect(snapMinutes(8)).toBe(15);
    expect(snapMinutes(465)).toBe(465);
    // the far end of the track is the next midnight: the same sky as the first
    expect(snapMinutes(1440)).toBe(0);
    expect(snapMinutes(1435)).toBe(0);
  });

  it("starts at the time now", () => {
    expect(nowMinutes(new Date(2026, 11, 6, 7, 44))).toBe(7 * 60 + 45);
    expect(nowMinutes(new Date(2026, 11, 6, 23, 59))).toBe(0);
  });

  it("is today at that hour, for the sky", () => {
    const d = dateAt(19 * 60 + 30, new Date(2026, 11, 6, 9, 12, 33));
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]).toEqual([2026, 11, 6, 19, 30, 0]);
  });
});
