import { describe, expect, it } from "vitest";

import { stamp } from "../things/time";
import { addedLine, postTime, postTimeSpoken } from "./time";

const NOW = new Date(2026, 9, 16, 15, 30).getTime();
/** The helpers set a no-break space between a month and its day and before AM/PM. */
const plain = (text: string) => text.replace(/\s/g, " ");
const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();

describe("the time on a post", () => {
  it("says just now, minutes and hours for today", () => {
    expect(postTime(NOW - 20_000, NOW)).toBe("Just now");
    expect(postTime(NOW + 5_000, NOW)).toBe("Just now");
    expect(postTime(at(16, 15, 18), NOW)).toBe("12m ago");
    expect(postTime(at(16, 12, 30), NOW)).toBe("3h ago");
  });

  it("says Yesterday, a weekday for the week and the date after that", () => {
    expect(postTime(at(15, 23, 50), NOW)).toBe("Yesterday");
    expect(postTime(at(13, 9), NOW)).toBe("Tue");
    expect(plain(postTime(at(3, 9), NOW))).toBe("Oct 3");
  });

  it("is spoken as words", () => {
    expect(postTimeSpoken(at(16, 15, 29), NOW)).toBe("1 minute ago");
    expect(postTimeSpoken(at(16, 12, 30), NOW)).toBe("3 hours ago");
    expect(postTimeSpoken(at(15, 9), NOW)).toBe("yesterday");
    expect(postTimeSpoken(at(13, 9), NOW)).toBe("on Tue");
  });

  it("says when it was added, for the reason sheet", () => {
    expect(addedLine(at(16, 7, 4), NOW)).toBe(`Added today at ${stamp(at(16, 7, 4))}`);
    expect(addedLine(at(15, 7, 4), NOW)).toBe(`Added yesterday at ${stamp(at(15, 7, 4))}`);
    expect(addedLine(at(13, 7, 4), NOW)).toBe(`Added Tue at ${stamp(at(13, 7, 4))}`);
    expect(plain(addedLine(at(3, 7, 4), NOW))).toBe("Added Oct 3 at 7:04 AM");
  });
});
