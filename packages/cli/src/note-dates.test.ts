import { describe, expect, test } from "vitest";
import { datedOnClock, datedSentence, dayInZone, onlyStatesToday, relativeDayWord } from "./note-dates.ts";

describe("the relative day a note's words rest on", () => {
  test("names the word when the day is given only by where today stands", () => {
    expect(relativeDayWord("Caroline went to her support group yesterday")).toBe("yesterday");
    expect(relativeDayWord("Melanie's daughter's birthday concert was last night")).toBe("last night");
    expect(relativeDayWord("Jon got mentored last Tuesday")).toBe("last tuesday");
    expect(relativeDayWord("The mixer broke two weeks ago")).toBe("two weeks ago");
    expect(relativeDayWord("The mixer broke 3 days ago")).toBe("3 days ago");
    expect(relativeDayWord("Dentist tomorrow at 3 pm")).toBe("tomorrow");
  });

  test("says nothing for a day written out, or no day at all", () => {
    expect(relativeDayWord("Caroline went to her support group on 7 May 2026, the day before yesterday's talk")).toBeUndefined();
    expect(relativeDayWord("Went to the workshop on Saturday 27 May")).toBeUndefined();
    expect(relativeDayWord("Jon was mentored on 2026-06-15, yesterday for him")).toBeUndefined();
    expect(relativeDayWord("Met the vet on May 9")).toBeUndefined();
    expect(relativeDayWord("Mira lives in Oakland")).toBeUndefined();
    expect(relativeDayWord("Prefers an aisle seat on every flight")).toBeUndefined();
  });
});

describe("datedSentence: the day a single-day word stands for", () => {
  const Today = "2026-11-13";

  test("yesterday from a stated day", () => {
    expect(datedSentence("my friend went to her support group yesterday", "it's 8 May. my friend went to her support group yesterday", Today)).toBe(
      "my friend went to her support group yesterday (7 May)",
    );
    expect(datedSentence("we met yesterday.", "Today is Monday, May 8th. we met yesterday.", Today)).toBe("we met yesterday (7 May).");
    expect(datedSentence("we met 3 days ago", "today's the 8th of May 2026. we met 3 days ago", Today)).toBe("we met 3 days ago (5 May 2026)");
  });

  test("from the clock with a year", () => {
    expect(datedSentence("the mixer broke yesterday", "the mixer broke yesterday", Today)).toBe("the mixer broke yesterday (12 Nov 2026)");
    expect(datedSentence("dentist tomorrow", "dentist tomorrow", Today)).toBe("dentist tomorrow (14 Nov 2026)");
    expect(datedSentence("it rained last night", "it rained last night", Today)).toBe("it rained last night (12 Nov 2026)");
  });

  test("1 March from a stated 2 March crosses the month, and a 1 Jan crosses the year", () => {
    expect(datedSentence("we met yesterday", "it's 2 March. we met yesterday", Today)).toBe("we met yesterday (1 Mar)");
    expect(datedSentence("we met yesterday", "it's 1 January. we met yesterday", "2026-01-01")).toBe("we met yesterday (31 Dec)");
    expect(datedSentence("we met yesterday", "it's 1 January. we met yesterday", Today)).toBe("we met yesterday (31 Dec)");
  });

  test("a span word is resolved to its month, year or week, in a bracket beside the words", () => {
    const at = "2026-11-20";
    const theo = "my cousin Theo moved to Lisbon last month";
    expect(datedSentence(theo, theo, at)).toBe("my cousin Theo moved to Lisbon last month (October 2026)");
    expect(datedSentence(`${theo}.`, theo, at)).toBe("my cousin Theo moved to Lisbon last month (October 2026).");
    expect(datedSentence("we moved last year", "we moved last year", at)).toBe("we moved last year (2025)");
    expect(datedSentence("we met last week", "we met last week", at)).toBe("we met last week (week of 9 Nov 2026)");
    expect(datedSentence("we met 3 months ago", "we met 3 months ago", at)).toBe("we met 3 months ago (August 2026)");
    expect(datedSentence("we met two years ago", "we met two years ago", at)).toBe("we met two years ago (2024)");
    expect(datedSentence("we move next month", "we move next month", "2026-12-20")).toBe("we move next month (January 2027)");
    expect(datedSentence("it began this year", "it began this year", at)).toBe("it began this year (2026)");
  });

  test("a resolved span is no relative word any more; an unresolved one still is", () => {
    expect(relativeDayWord("Theo moved to Lisbon last month (October 2026).")).toBeUndefined();
    expect(relativeDayWord("Theo moved to Lisbon last year (2025)")).toBeUndefined();
    expect(relativeDayWord("Theo moved to Lisbon last month")).toBe("last month");
    expect(relativeDayWord("Theo moved to Lisbon last month, in the spring")).toBe("last month");
  });

  test("last Tuesday stays undefined, as does a mix of days", () => {
    expect(datedSentence("we met last Tuesday", "it's 8 May. we met last Tuesday", Today)).toBeUndefined();
    expect(datedSentence("we met yesterday and last week", "we met yesterday and last week", Today)).toBeUndefined();
    expect(datedSentence("we met a few days ago", "we met a few days ago", Today)).toBeUndefined();
  });

  test("two stated dates stay undefined", () => {
    expect(datedSentence("we met yesterday", "it's 8 May. it's 9 June. we met yesterday", Today)).toBeUndefined();
  });

  test("a sentence that already names its day, or has no day word, is untouched", () => {
    expect(datedSentence("we met on 7 May, not yesterday", "it's 8 May. we met on 7 May, not yesterday", Today)).toBeUndefined();
    expect(datedSentence("Mira lives in Oakland", "it's 8 May. Mira lives in Oakland", Today)).toBeUndefined();
  });

  test("the day on a clock in the person's zone", () => {
    const at = Date.UTC(2026, 10, 13, 3, 0);
    expect(dayInZone(at, "America/Los_Angeles")).toBe("2026-11-12");
    expect(dayInZone(at, undefined)).toBe("2026-11-13");
    expect(dayInZone(at, "Not/AZone")).toBe("2026-11-13");
  });
});

test("a stated 31 Feb is no anchor, so the clock's day is used", () => {
  expect(datedSentence("she went yesterday", "it's 31 Feb", "2026-11-13")).not.toMatch(/Mar/);
});

describe("a sentence that carries the day the person says it is", () => {
  test("is dated from that day, and the bare statement of the day is no fact", () => {
    const said = "it's 14 August. Melanie told me last night was her daughter's birthday concert";
    expect(datedSentence(said, said, "2026-11-15")).toBe("it's 14 August. Melanie told me last night was her daughter's birthday concert (13 Aug)");
    expect(onlyStatesToday("it's 14 August.")).toBe(true);
    expect(onlyStatesToday("it's 14 August. Melanie told me last night was her daughter's birthday concert")).toBe(false);
    expect(onlyStatesToday("Melanie's concert was on 14 August")).toBe(false);
    // the clock's day in the person's zone, as the intake's keep and code's own note read it
    expect(datedOnClock("we met yesterday", "we met yesterday", Date.UTC(2026, 10, 15, 1), "America/Los_Angeles")).toBe("we met yesterday (13 Nov 2026)");
  });
});
