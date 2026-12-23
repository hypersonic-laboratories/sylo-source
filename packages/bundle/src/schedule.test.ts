import { describe, expect, it } from "vitest";
import { entryWhen, intervalMinutes, routineTimes, runsAt } from "./schedule.ts";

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

describe("an entry told apart from another of the same function", () => {
  it("says its times, and its days when it names any, in one order", () => {
    expect(entryWhen({ run: "check", every: "6h" })).toBe("every 6h");
    expect(entryWhen({ run: "check", at: ["08:00", "20:30"] })).toBe("at 08:00, 20:30");
    expect(entryWhen({ run: "check", at: ["08:00"], days: [7, 1, 1] })).toBe("at 08:00 on Mon, Sun");
  });

  it("fits a line of an update's list at its longest", () => {
    const at = ["00:00", "01:00", "02:00", "03:00", "04:00", "05:00", "06:00", "07:00"];
    expect(entryWhen({ run: "check", at, days: [1, 2, 3, 4, 5, 6, 7] }).length).toBeLessThanOrEqual(120);
  });

  it("is the one a signed schedule names only at the same times and days", () => {
    const entry = { run: "check", at: ["08:00"], days: [1, 5] };
    expect(runsAt(entry, { tz: "UTC", at: [480], days: [1, 5] })).toBe(true);
    expect(runsAt(entry, { tz: "UTC", at: [480] })).toBe(false);
    expect(runsAt(entry, { tz: "UTC", at: [540], days: [1, 5] })).toBe(false);
    expect(runsAt({ run: "check", every: "15m" }, { tz: "UTC", at: [480] })).toBe(false);
  });
});
