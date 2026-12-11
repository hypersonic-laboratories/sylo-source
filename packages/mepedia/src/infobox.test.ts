import { describe, expect, it } from "vitest";
import { PAGE_TYPES } from "./address.ts";
import { deriveArticle } from "./article.ts";
import {
  birthdayWords,
  fieldOf,
  formatDate,
  formatValue,
  INFOBOX_TEMPLATES,
  infoboxView,
  isPrivateKey,
  listItems,
  normaliseDates,
  parseDate,
  spanWords,
  templateGuide,
  whenWords,
} from "./infobox.ts";

/** 15 June 2026, local noon. */
const NOW = new Date(2026, 5, 15, 12).getTime();
const on = (year: number, month: number, day: number): number => new Date(year, month - 1, day, 12).getTime();

describe("templates", () => {
  it("has a box for each of the ten kinds and the person's own page, each key once", () => {
    for (const kind of [...PAGE_TYPES, "you" as const]) {
      const keys = INFOBOX_TEMPLATES[kind].map((field) => field.key);
      expect(keys.length, kind).toBeGreaterThan(2);
      expect(new Set(keys).size, kind).toBe(keys.length);
    }
    expect(Object.keys(INFOBOX_TEMPLATES).sort()).toEqual([...PAGE_TYPES, "you"].sort());
  });

  it("opens every page but the person's own with how the subject relates to them", () => {
    for (const kind of PAGE_TYPES) {
      expect(INFOBOX_TEMPLATES[kind][0]?.key, kind).toBe("subject_connection");
    }
    expect(fieldOf("you", "subject_connection")).toBeUndefined();
  });

  it("keeps health, medication and an exact address private, on a page's template and on any page by the floor", () => {
    expect(isPrivateKey("you", "allergy")).toBe(true);
    expect(isPrivateKey("you", "medication")).toBe(true);
    expect(isPrivateKey("you", "condition")).toBe(true);
    expect(isPrivateKey("place", "address")).toBe(true);
    expect(isPrivateKey("person", "condition")).toBe(true);
    expect(isPrivateKey("person", "salary")).toBe(true);
    expect(isPrivateKey("person", "birthday")).toBe(false);
    expect(isPrivateKey("you", "diet")).toBe(false);
  });

  it("tells the writer each kind's keys and formats, from constants alone", () => {
    const guide = templateGuide();
    expect(guide).toHaveLength(10);
    expect(guide[0]).toContain("birthday (date)");
    expect(guide.find((line) => line.includes("place:"))).toContain("type (one of home, city");
    expect(guide.find((line) => line.includes("event:"))).toContain("with (list of pages)");
    expect(guide.join("\n")).not.toMatch(/\bAna\b/);
  });
});

describe("dates", () => {
  it("reads the four spellings, and refuses a day the calendar lacks", () => {
    expect(parseDate("1990-05-03")).toEqual({ year: 1990, month: 5, day: 3 });
    expect(parseDate("--11-03")).toEqual({ month: 11, day: 3 });
    expect(parseDate("1990-05")).toEqual({ year: 1990, month: 5 });
    expect(parseDate("1990")).toEqual({ year: 1990 });
    expect(parseDate("--02-29")).toEqual({ month: 2, day: 29 });
    for (const bad of ["1990-02-30", "2023-02-29", "1990-13-01", "May 1990", "3/5/1990", "", "1990-5-3", "--00-10"]) {
      expect(parseDate(bad), bad).toBeUndefined();
    }
  });

  it("says a date as a reader does", () => {
    expect(formatDate({ year: 1990, month: 5, day: 3 })).toBe("May 3, 1990");
    expect(formatDate({ month: 11, day: 3 })).toBe("Nov 3");
    expect(formatDate({ year: 1990, month: 5 })).toBe("May 1990");
    expect(formatDate({ year: 1990 })).toBe("1990");
  });

  it("leaves out the year only when it is the current year", () => {
    expect(formatDate({ year: 2026, month: 6, day: 15 }, NOW)).toBe("Jun 15");
    expect(formatDate({ year: 2025, month: 6, day: 15 }, NOW)).toBe("Jun 15, 2025");
    expect(formatDate({ year: 2027, month: 1, day: 2 }, NOW)).toBe("Jan 2, 2027");
    expect(formatDate({ year: 2026, month: 6 }, NOW)).toBe("Jun 2026");
    expect(formatDate({ year: 2026 }, NOW)).toBe("2026");
    // the same moment a year on: last year's day keeps its year
    expect(formatDate({ year: 2026, month: 6, day: 15 }, on(2027, 6, 15))).toBe("Jun 15, 2026");
    // no clock, no leaving out: an export outlives the day
    expect(formatDate({ year: 2026, month: 6, day: 15 })).toBe("Jun 15, 2026");
  });

  it("works a birthday's age out against now, and never stores it", () => {
    const born = parseDate("1990-05-03") ?? {};
    expect(birthdayWords(born, NOW)).toBe("May 3, 1990 (36)");
    // the same birthday a year on is a year older: nothing is kept
    expect(birthdayWords(born, on(2027, 6, 15))).toBe("May 3, 1990 (37)");
    // not yet this year: one less
    expect(birthdayWords(parseDate("1990-11-03") ?? {}, NOW)).toBe("Nov 3, 1990 (35)");
    // a birthday in the next two weeks says what is coming, and today says so
    expect(birthdayWords(parseDate("1990-06-20") ?? {}, NOW)).toBe("Jun 20, 1990 (turning 36)");
    expect(birthdayWords(parseDate("1990-06-15") ?? {}, NOW)).toBe("Jun 15, 1990 (36 today)");
    expect(birthdayWords(parseDate("1990-06-14") ?? {}, NOW)).toBe("Jun 14, 1990 (36)");
    // no year, no age
    expect(birthdayWords(parseDate("--11-03") ?? {}, NOW)).toBe("Nov 3");
    expect(birthdayWords(parseDate("1990-05") ?? {}, NOW)).toBe("May 1990");
    // a pet under a year old counts months; a date in the future is only a date
    expect(birthdayWords(parseDate("2026-01-10") ?? {}, NOW)).toBe("Jan 10 (5 months)");
    expect(birthdayWords(parseDate("2027-01-10") ?? {}, NOW)).toBe("Jan 10, 2027");
    // born today is under a month old: the date alone, as for any baby under a month, never "(0 today)"
    expect(birthdayWords(parseDate("2026-06-15") ?? {}, NOW)).toBe("Jun 15");
    expect(birthdayWords(parseDate("2026-06-01") ?? {}, NOW)).toBe("Jun 1");
  });

  it("says how far off an event is", () => {
    expect(whenWords(parseDate("2026-06-27") ?? {}, NOW)).toBe("Jun 27 (in 12 days)");
    expect(whenWords(parseDate("2024-06-15") ?? {}, NOW)).toBe("Jun 15, 2024 (2 years ago)");
    expect(whenWords(parseDate("2026-06-15") ?? {}, NOW)).toBe("Jun 15 (today)");
    expect(whenWords(parseDate("2026-06-16") ?? {}, NOW)).toBe("Jun 16 (tomorrow)");
    expect(whenWords(parseDate("2026-06-14") ?? {}, NOW)).toBe("Jun 14 (yesterday)");
    expect(whenWords(parseDate("2026-10-15") ?? {}, NOW)).toBe("Oct 15 (in 4 months)");
    expect(whenWords(parseDate("2026-08") ?? {}, NOW)).toBe("Aug 2026");
  });

  it("says a span as a reader does", () => {
    expect(spanWords("2019", "2022")).toBe("2019 to 2022");
    expect(spanWords("2024-08", undefined)).toBe("since Aug 2024");
    expect(spanWords(undefined, "2025-03-04")).toBe("until Mar 4, 2025");
    expect(spanWords(undefined, undefined)).toBeUndefined();
  });
});

describe("values", () => {
  it("splits a list on semicolons, or on commas outside brackets", () => {
    expect(listItems("peanuts; shellfish (severe, anaphylaxis)")).toEqual(["peanuts", "shellfish (severe, anaphylaxis)"]);
    expect(listItems("English, Portuguese")).toEqual(["English", "Portuguese"]);
    expect(listItems("shellfish (severe, anaphylaxis), nuts")).toEqual(["shellfish (severe, anaphylaxis)", "nuts"]);
    expect(listItems(" ; ")).toEqual([]);
  });

  it("says a date in a row the template has no field for, or in free text, month first", () => {
    expect(formatValue(undefined, "2026-10-20", NOW)).toBe("Oct 20");
    expect(formatValue(undefined, "2025-10-20", NOW)).toBe("Oct 20, 2025");
    expect(formatValue(fieldOf("person", "occupation"), "started 12 May 1990", NOW)).toBe("started May 12, 1990");
    expect(formatValue(undefined, "sometime in May", NOW)).toBe("sometime in May");
  });

  it("draws each type, and leaves a value it can't read as it was written", () => {
    expect(formatValue(fieldOf("person", "birthday"), "1990-05-03", NOW)).toBe("May 3, 1990 (36)");
    expect(formatValue(fieldOf("person", "birthday"), "sometime in May", NOW)).toBe("sometime in May");
    expect(formatValue(fieldOf("person", "met"), "2019-09", NOW)).toBe("Sep 2019");
    expect(formatValue(fieldOf("you", "languages"), "English; Portuguese", NOW)).toBe("English, Portuguese");
    expect(formatValue(fieldOf("place", "type"), "restaurant", NOW)).toBe("Restaurant");
    expect(formatValue(fieldOf("place", "type"), "tapas bar", NOW)).toBe("tapas bar");
    expect(formatValue(fieldOf("person", "based_in"), "[[place/porto|Porto]]", NOW)).toBe("[[place/porto|Porto]]");
    expect(formatValue(undefined, "1990-05-03", NOW)).toBe("May 3, 1990");
  });
});

const ANA = [
  "[fact subject_connection]: <Your sister [^n1]>",
  "[fact hobby]: <Pottery [^n2]>",
  "[fact workplace]: <[[org/lumen|Lumen]] [^n3]>",
  "[fact birthday]: <1990-05-03 [^n4]>",
  "[fact based_in]: <[[place/porto|Porto]] [^n5]> {2024-08..}",
  "[fact condition]: <asthma [^n6]>",
  "",
  "Ana is your sister.[^n1]",
].join("\n");

describe("the box of a page", () => {
  const view = infoboxView("person", deriveArticle(ANA).infobox, NOW);

  it("draws the callout first, the template's rows in its order, then the article's own", () => {
    expect(view.rows.map((row) => row.key)).toEqual(["subject_connection", "birthday", "based_in", "workplace", "hobby"]);
    expect(view.rows[0]).toMatchObject({ label: "Relation", value: "Your sister", callout: true, template: true });
    expect(view.rows[1]).toMatchObject({ label: "Birthday", value: "May 3, 1990 (36)", template: true });
    expect(view.rows[2]).toMatchObject({ label: "Lives in", value: "[[place/porto|Porto]]", when: "since Aug 2024" });
    expect(view.rows[4]).toMatchObject({ label: "Hobby", value: "Pottery", template: false });
  });

  it("puts a private row in the private group, never among the rows", () => {
    expect(view.private.map((row) => row.key)).toEqual(["condition"]);
    expect(view.rows.some((row) => row.key === "condition")).toBe(false);
  });

  it("works the age out again for a later day", () => {
    const later = infoboxView("person", deriveArticle(ANA).infobox, on(2030, 6, 15));
    expect(later.rows.find((row) => row.key === "birthday")?.value).toBe("May 3, 1990 (40)");
  });

  it("keeps a page with no template rows whole, in the article's order", () => {
    const rows = deriveArticle("[fact a_thing]: <One [^n1]>\n[fact another]: <Two [^n1]>\n\nIt is.[^n1]").infobox;
    expect(infoboxView("concept", rows, NOW).rows.map((row) => row.key)).toEqual(["a_thing", "another"]);
    expect(infoboxView("concept", [], NOW)).toEqual({ kind: "concept", rows: [], private: [] });
  });
});

describe("dates inside a fact's words", () => {
  const says = (text: string, now?: number): string => normaliseDates(text, now);

  it("rewrites a day-first date to month first", () => {
    expect(says("Lena was born 12 May 1990")).toBe("Lena was born May 12, 1990");
    expect(says("started on 14 September 2026.")).toBe("started on Sep 14, 2026.");
    expect(says("moved 3 Mar 2019, then 5 Sept 2020")).toBe("moved Mar 3, 2019, then Sep 5, 2020");
    expect(says("born on the 3rd of March 2019")).toBe("born on the 3rd of March 2019");
    expect(says("born 3rd March 2019")).toBe("born Mar 3, 2019");
    expect(says("born 12 May, 1990")).toBe("born May 12, 1990");
    expect(says("on 1 Jan. 2020")).toBe("on Jan 1, 2020");
  });

  it("shortens a long month and keeps month-first dates month first", () => {
    expect(says("starts at Northwind on September 14, 2026")).toBe("starts at Northwind on Sep 14, 2026");
    expect(says("born May 12th, 1990")).toBe("born May 12, 1990");
    expect(says("on Oct 20, 2026 she called")).toBe("on Oct 20, 2026 she called");
    expect(says("born 1990-05-12 in Lisbon")).toBe("born May 12, 1990 in Lisbon");
  });

  it("writes a day with no year, when the sentence ends the date", () => {
    expect(says("job at Northwind since 14 September, noted")).toBe("job at Northwind since Sep 14, noted");
    expect(says("birthday is 3 March.")).toBe("birthday is Mar 3.");
    expect(says("flies 2 June and returns 9 June")).toBe("flies Jun 2 and returns Jun 9");
    expect(says("back on 14 September")).toBe("back on Sep 14");
    expect(says("Your anniversary is 14 June each year.")).toBe("Your anniversary is Jun 14 each year.");
    expect(says("renews 3 February every year")).toBe("renews Feb 3 every year");
  });

  it("shortens a long month with a day and no year", () => {
    expect(says("Your anniversary is on June 14.")).toBe("Your anniversary is on Jun 14.");
    expect(says("flies March 3 and back April 9, noted")).toBe("flies Mar 3 and back Apr 9, noted");
    expect(says("it is due September 14 each year")).toBe("it is due Sep 14 each year");
    // May is already short, and a month with a number after it that is not a day is left alone
    expect(says("on May 14.")).toBe("on May 14.");
    expect(says("walked March 3 miles")).toBe("walked March 3 miles");
    expect(says("in March 2019")).toBe("in March 2019");
  });

  it("leaves out the current year, and only that one", () => {
    expect(says("started 14 September 2026", NOW)).toBe("started Sep 14");
    expect(says("started 14 September 2025", NOW)).toBe("started Sep 14, 2025");
    expect(says("started 14 September 2026", on(2027, 1, 5))).toBe("started Sep 14, 2026");
    expect(says("born 12 May 1990", NOW)).toBe("born May 12, 1990");
  });

  it("is conservative: a month alone, a bad day, a time, a version or a following word is left as written", () => {
    for (const same of [
      "grumpy old beagle born in March 2019",
      "born May 1990",
      "the 2 March meetings",
      "31 February 2020",
      "30 Feb 2020",
      "32 May 1990",
      "0 May 1990",
      "2026-13-40",
      "2026-02-30",
      "v1.12 May 1990",
      "meet at 12:30 May 1990",
      "123 May 1990",
      "12 May 19900",
      "12 May 199",
      "12 Mayor 1990",
      "I may 12 times",
      "call 555-2026-10-20",
      "2026-10-20T10:00",
      "12 may 1990",
      "12/05/1990",
      "",
      "Likes coffee",
    ]) {
      expect(says(same), same).toBe(same);
    }
  });

  it("is idempotent", () => {
    for (const text of ["born 12 May 1990 and moved 14 September", "since 1990-05-12", "on September 14, 2026"]) {
      expect(says(says(text))).toBe(says(text));
      expect(says(says(text, NOW), NOW)).toBe(says(text, NOW));
    }
  });
});
