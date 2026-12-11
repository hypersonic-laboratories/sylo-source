import { describe, expect, test } from "vitest";
import { plainTitle } from "./plain-title.ts";

describe("plainTitle", () => {
  test("the bell the model put on a task's title is gone", () => {
    expect(plainTitle("Checking LinkedIn notifications 🔔")).toBe("Checking LinkedIn notifications");
    expect(plainTitle(`Checking LinkedIn notifications ${"\u{1F514}"}${"\u{FE0F}"}`)).toBe("Checking LinkedIn notifications");
    expect(plainTitle("🔔 Checking LinkedIn notifications")).toBe("Checking LinkedIn notifications");
  });

  test("emoji of every kind: joined, flagged, toned, keycapped", () => {
    expect(plainTitle("🍜 Best ramen in SF")).toBe("Best ramen in SF");
    expect(plainTitle("✈️ Flights to Lisbon ✨")).toBe("Flights to Lisbon");
    expect(plainTitle("Kindle prices 👨‍👩‍👧 🇵🇱 👍🏽")).toBe("Kindle prices");
    expect(plainTitle("Top 3️⃣ picks")).toBe("Top 3 picks");
    expect(plainTitle("🔋")).toBe("");
  });

  test("Markdown marks come off and the words stay", () => {
    expect(plainTitle("**MX Master 3S** prices")).toBe("MX Master 3S prices");
    expect(plainTitle("## Weekly *review*")).toBe("Weekly review");
    expect(plainTitle("`sylo task` notes")).toBe("sylo task notes");
    expect(plainTitle("Read [the docs](https://example.com/a) first")).toBe("Read the docs first");
    expect(plainTitle("__Bold__ and ~~gone~~")).toBe("Bold and gone");
    expect(plainTitle("Title: <b>Bold</b>")).toBe("Title: Bold");
  });

  test("stray symbols and separators at either end, and arrows, ticks and boxes anywhere", () => {
    expect(plainTitle("- Booking a table")).toBe("Booking a table");
    expect(plainTitle("• Booking a table –")).toBe("Booking a table");
    expect(plainTitle("✓ Done → next ▶")).toBe("Done next");
    expect(plainTitle("  Many\n\tspaces   here ​ ")).toBe("Many spaces here");
  });

  test("what is part of a name stays", () => {
    for (const keep of [
      "Sony WH-1000XM6 under $400",
      "C++ vs C#",
      "Acme™ 2 © 2026",
      "Q&A with Maya's team",
      "100% off, 20°C in Lisbon",
      "What should I cook tonight?",
      "snake_case_name in Python",
      "Café déjà vu 東京 トウキョウ",
      "2 * 3 = 6",
      "Fix <select> bug",
      "Compare <div> and <span>",
      "a <b and c> d",
      "1 < 2 and 3 > 2",
    ]) {
      expect(plainTitle(keep)).toBe(keep);
    }
  });

  test("markup comes off as a tag: paired, with attributes, self-closed, a break", () => {
    expect(plainTitle("<b>bold</b> answer")).toBe("bold answer");
    expect(plainTitle('See <a href="https://example.com">the docs</a>')).toBe("See the docs");
    expect(plainTitle("Open <img/src=x onerror=alert(1)> now")).toBe("Open now");
    // biome-ignore lint/security/noSecrets: markup written as text, which only looks random.
    expect(plainTitle("Open <svg/onload=alert(1)>x</svg>")).toBe("Open x");
    expect(plainTitle("Line<br>break and a<br/>rule")).toBe("Linebreak and arule");
  });

  test("a picture before a heading mark leaves the same title on a second wash", () => {
    const once = plainTitle("\u{1F4CC} # Pinned");
    expect(once).toBe("Pinned");
    expect(plainTitle(once)).toBe(once);
  });

  test("an em dash or a spaced en dash that joins two halves becomes a spaced hyphen, whatever spacing the model wrote", () => {
    expect(plainTitle("Book a table \u2014 my copy")).toBe("Book a table - my copy");
    expect(plainTitle("Book a table\u2014my copy")).toBe("Book a table - my copy");
    expect(plainTitle("Book a table  \u2014  my copy")).toBe("Book a table - my copy");
    expect(plainTitle("Coach \u2013 my copy")).toBe("Coach - my copy");
    expect(plainTitle("Coach\u2013 my copy")).toBe("Coach - my copy");
    expect(plainTitle("Plan \u2014 A \u2014 B")).toBe("Plan - A - B");
    expect(plainTitle("Trip \u2014")).toBe("Trip");
    expect(plainTitle("\u2014 Trip")).toBe("Trip");
    for (const title of ["Book a table \u2014 my copy", "A\u2014B", "Q3 \u2013 plan"]) {
      const once = plainTitle(title);
      expect(once).not.toMatch(/[\u2013\u2014]/u);
      expect(plainTitle(once)).toBe(once);
    }
  });

  test("an en dash with no space beside it joins a range and becomes a bare hyphen", () => {
    expect(plainTitle("Budget 2024\u201325")).toBe("Budget 2024-25");
    expect(plainTitle("Pages 3\u20135 notes")).toBe("Pages 3-5 notes");
  });

  test("every other dash a model might write does the same, by what it does and not from a short list", () => {
    const Long = ["\u2015", "\u2E3A", "\u2E3B", "\uFE31", "\uFE58"];
    for (const dash of Long) {
      expect(plainTitle(`Book a table ${dash} my copy`)).toBe("Book a table - my copy");
      expect(plainTitle(`Book a table${dash}my copy`)).toBe("Book a table - my copy");
    }
    // the short ones, with space beside them, join two halves; without, a range
    for (const dash of ["\u2012", "\uFE32"]) {
      expect(plainTitle(`Coach ${dash} my copy`)).toBe("Coach - my copy");
      expect(plainTitle(`Budget 2024${dash}25`)).toBe("Budget 2024-25");
    }
    // a variant of the hyphen is a hyphen
    for (const hyphen of ["\u2010", "\u2011", "\uFE63", "\uFF0D"]) {
      expect(plainTitle(`Book a table ${hyphen} my copy`)).toBe("Book a table - my copy");
      expect(plainTitle(`Follow${hyphen}up`)).toBe("Follow-up");
    }
    // a minus sign that stands where a dash would
    expect(plainTitle("Plan \u2212 my copy")).toBe("Plan - my copy");
    // and nothing is left over
    for (const title of [...Long, "\u2012", "\uFE32", "\u2010", "\u2011", "\uFE63", "\uFF0D"].map((dash) => `A ${dash} B${dash}C`)) {
      const once = plainTitle(title);
      expect(once).not.toMatch(/[\u2010-\u2015\u2E3A\u2E3B\uFE31\uFE32\uFE58\uFE63\uFF0D]/u);
      expect(plainTitle(once)).toBe(once);
    }
  });

  test("hyphens, negative numbers and code flags are words, not dashes, and stay", () => {
    for (const title of [
      "Follow-up plan",
      "x-y-z notes",
      "Run rm -rf build",
      "Use --force sparingly",
      "Temperature \u22125 degrees",
      "Score 3\u22122",
      "Sign\u2212in",
    ]) {
      expect(plainTitle(title)).toBe(title);
    }
  });

  test("is total, and idempotent", () => {
    expect(plainTitle("")).toBe("");
    expect(plainTitle("***")).toBe("");
    const once = plainTitle("**🔔** — _Weekly_ [plan](x) ✨");
    expect(once).toBe("Weekly plan");
    expect(plainTitle(once)).toBe(once);
  });
});
