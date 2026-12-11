import { formatError } from "@sylo/cli/output";
import { describe, expect, it } from "vitest";
import { dayLimitError, dayResetsAt, resetWords } from "./day-limit.ts";

const NOON = Date.UTC(2026, 9, 6, 12, 0);

describe("when the day's cap ends", () => {
  it("is the next 00:00 UTC", () => {
    expect(dayResetsAt(NOON)).toBe(Date.UTC(2026, 9, 7));
    expect(dayResetsAt(Date.UTC(2026, 9, 7))).toBe(Date.UTC(2026, 9, 8));
    expect(dayResetsAt(Date.UTC(2026, 9, 6, 23, 59, 59, 999))).toBe(Date.UTC(2026, 9, 7));
  });

  it.for([
    ["America/Los_Angeles", NOON, "5:00 pm today"],
    ["America/Los_Angeles", Date.UTC(2026, 9, 6, 1, 0), "5:00 pm tomorrow"],
    ["Asia/Tokyo", NOON, "9:00 am tomorrow"],
    ["Asia/Kolkata", NOON, "5:30 am tomorrow"],
    ["Europe/Lisbon", NOON, "1:00 am tomorrow"],
    // Just after UTC midnight in Tokyo it is already the morning of the day the cap ends in.
    ["Asia/Tokyo", Date.UTC(2026, 9, 6, 16, 0), "9:00 am today"],
    ["UTC", NOON, "midnight tonight"],
    ["Etc/GMT+12", NOON, "noon today"],
    [undefined, NOON, "midnight UTC"],
    ["Not/AZone", NOON, "midnight UTC"],
  ] as const)("says it for %s at %d as %s", ([zone, now, words]) => {
    expect(resetWords(now, zone)).toBe(`at ${words}`);
  });

  it("is an error in the format's limits, which says why, when it ends and to stop, without the words the product never uses", () => {
    for (const zone of [undefined, "America/Los_Angeles", "Pacific/Kiritimati"]) {
      const error = dayLimitError(NOON, zone);
      expect(error.code).toBe("limit_reached");
      expect(() => formatError(error)).not.toThrow();
      const text = `${error.message} ${error.hint}`.toLowerCase();
      expect(text).toContain("limit");
      expect(text).toContain("stop");
      expect(text).toContain("resets");
      for (const word of ["agent", "assistant", "bot", "device", "mac"]) {
        expect(text).not.toMatch(new RegExp(`\\b${word}`));
      }
    }
  });
});
