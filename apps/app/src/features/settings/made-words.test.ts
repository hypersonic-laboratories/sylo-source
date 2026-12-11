// When the person's own voice was made, as Settings › Phone calls says it: today, yesterday, then the date, by calendar days in the person's
// own zone, so a day of 23 or 25 hours (the clocks going back or forward) never says the wrong one.
import { afterAll, describe, expect, it } from "vitest";

// Toronto, the owner's zone: its clocks go back an hour on 1 November 2026 and forward on 14 March 2027. Each test file runs in a process of
// its own, so the zone is set here before any date is made, and put back after.
const zone = process.env.TZ;
process.env.TZ = "America/Toronto";
afterAll(() => {
  process.env.TZ = zone;
});

const { madeWords } = await import("./made-words");

describe("when your voice was made", () => {
  it("says today and yesterday on an ordinary day", () => {
    const now = new Date(2026, 9, 15, 9, 0).getTime();
    expect(madeWords(new Date(2026, 9, 15, 0, 10).getTime(), now)).toBe("Made today");
    expect(madeWords(new Date(2026, 9, 14, 23, 30).getTime(), now)).toBe("Made yesterday");
    expect(madeWords(new Date(2026, 9, 13, 23, 30).getTime(), now)).not.toBe("Made yesterday");
  });

  it("says yesterday late on the day the clocks went back, a day of 25 hours", () => {
    const now = new Date(2026, 10, 1, 23, 30).getTime();
    expect(madeWords(new Date(2026, 9, 31, 10, 0).getTime(), now)).toBe("Made yesterday");
    expect(madeWords(new Date(2026, 10, 1, 0, 30).getTime(), now)).toBe("Made today");
  });

  it("says yesterday just after midnight after the clocks went forward, a day of 23 hours, and never for the day before", () => {
    const now = new Date(2027, 2, 15, 0, 30).getTime();
    expect(madeWords(new Date(2027, 2, 14, 12, 0).getTime(), now)).toBe("Made yesterday");
    expect(madeWords(new Date(2027, 2, 13, 23, 45).getTime(), now)).not.toBe("Made yesterday");
  });
});
