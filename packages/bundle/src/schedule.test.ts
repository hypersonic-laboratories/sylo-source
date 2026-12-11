import { describe, expect, it } from "vitest";
import { intervalMinutes, routineTimes } from "./schedule.ts";

describe("routineTimes", () => {
  it("gives 48 half-hour times for a 30m interval", () => {
    const got = routineTimes({ run: "check", every: "30m" }, "Europe/Paris");
    expect(got?.tz).toBe("Europe/Paris");
    expect(got?.at).toHaveLength(48);
    expect(got?.at[0]).toBe(0);
    expect(got?.at[47]).toBe(1410);
  });

  it("has no signed form under 30 minutes", () => {
    expect(routineTimes({ run: "check", every: "15m" }, "UTC")).toBeUndefined();
  });

  it("copies at times and days, sorted and unique", () => {
    expect(routineTimes({ run: "check", at: ["09:30", "08:00", "08:00"], days: [5, 1, 1] }, "Asia/Tokyo")).toEqual({
      tz: "Asia/Tokyo",
      at: [480, 570],
      days: [1, 5],
    });
    expect(routineTimes({ run: "check", at: ["23:59"] }, "UTC")).toEqual({ tz: "UTC", at: [1439] });
  });

  it("reads the interval of an every entry only", () => {
    expect(intervalMinutes({ run: "check", every: "2h" })).toBe(120);
    expect(intervalMinutes({ run: "check", at: ["08:00"] })).toBeUndefined();
  });
});
