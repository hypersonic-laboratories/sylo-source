// The time a conversation in Chat history shows: the time today, then "Yesterday", a weekday within the week, then the date, by calendar days
// in the person's own zone, so a day of 23 or 25 hours (the clocks going back or forward) moves no row into the wrong day.
import { afterAll, describe, expect, it } from "vitest";

// Toronto, the owner's zone: its clocks go back an hour on 1 November 2026 and forward on 14 March 2027. Each test file runs in a process of
// its own, so the zone is set here before any date is made, and put back after.
const zone = process.env.TZ;
process.env.TZ = "America/Toronto";
afterAll(() => {
  process.env.TZ = zone;
});

const { whenWords } = await import("./history-words");

describe("the time a conversation shows", () => {
  it("says Yesterday for the day before, and a weekday within the week, on an ordinary day", () => {
    const now = new Date(2026, 9, 15, 9, 0).getTime();
    expect(whenWords(new Date(2026, 9, 14, 23, 30).getTime(), now)).toBe("Yesterday");
    expect(whenWords(new Date(2026, 9, 12, 8, 0).getTime(), now)).toBe("Mon");
    expect(whenWords(new Date(2026, 9, 8, 8, 0).getTime(), now)).toBe("Oct 8");
    expect(whenWords(new Date(2025, 9, 8, 8, 0).getTime(), now)).toBe("Oct 8, 2025");
  });

  it("says Yesterday for a chat just after midnight on the day the clocks went back, a day of 25 hours", () => {
    const now = new Date(2026, 10, 2, 9, 0).getTime();
    expect(whenWords(new Date(2026, 10, 1, 0, 30).getTime(), now)).toBe("Yesterday");
    expect(whenWords(new Date(2026, 9, 27, 0, 30).getTime(), now)).toBe("Tue");
    expect(whenWords(new Date(2026, 9, 26, 0, 30).getTime(), now)).toBe("Oct 26");
  });

  it("says the weekday for a chat late on the day before the clocks went forward, two days back", () => {
    const now = new Date(2027, 2, 15, 9, 0).getTime();
    expect(whenWords(new Date(2027, 2, 13, 23, 30).getTime(), now)).toBe("Sat");
    expect(whenWords(new Date(2027, 2, 14, 23, 30).getTime(), now)).toBe("Yesterday");
  });
});
