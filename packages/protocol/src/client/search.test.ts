import { describe, expect, test } from "vitest";
import { MAX_SEARCH_EXCERPT, MAX_SEARCH_MARKS, searchHitSchema } from "./frames.ts";
import { compared } from "./keeping.ts";
import { ELLIPSIS, EXCERPT_REACH, findIn, foldCodePoint, searchFold, searchTerms, searchWords } from "./search.ts";

/** The excerpt with each mark in brackets, to read a case at a glance. */
function shown(words: string, query: string): string | undefined {
  const found = findIn(searchWords(words), searchTerms(query));
  if (found === undefined) {
    return undefined;
  }
  const chars = Array.from(found.excerpt);
  for (const [start, end] of [...found.marks].reverse()) {
    chars.splice(end, 0, "]");
    chars.splice(start, 0, "[");
  }
  return chars.join("");
}

describe("the compare form", () => {
  test("is compared's, code point by code point, with no case and no accent", () => {
    expect(searchFold("Café CRÈME brûlée")).toBe("cafe creme brulee");
    expect(searchFold("Straße")).toBe("strasse");
    expect(searchFold("ﬁne")).toBe("fine");
    expect(searchFold("İstanbul")).toBe("istanbul");
    expect(searchFold("ΟΔΟΣ οδός")).toBe("οδοσ οδοσ");
    expect(searchFold("it’s – fine")).toBe("it's - fine");
    expect(searchFold("Ｆｕｌｌ")).toBe("full");
    // A word written through a character no screen draws is the word it is shown as.
    expect(searchFold("he​alth")).toBe("health");
    expect(searchFold("he\u0008alth")).toBe("health");
    // Another script's marks make another letter: they stay.
    expect(searchFold("किताब")).toBe("किताब".normalize("NFKD"));
  });

  test("takes ASCII the way compared does, without asking it", () => {
    for (let point = 0; point < 0x80; point++) {
      const char = String.fromCharCode(point);
      expect(foldCodePoint(char), `U+${point.toString(16)}`).toBe(compared(char).normalize("NFKD"));
    }
  });

  test("folds a whole text as it folds each code point, so a word and a part of a message compare alike", () => {
    const text = "Él dijo: «Ça va?» Straße ΣΟΦΟΣ é";
    expect(searchFold(text)).toBe(Array.from(text, foldCodePoint).join(""));
  });
});

describe("a query's words", () => {
  test("are its compare form split at white space, each once", () => {
    expect(searchTerms("  Lisbon   café  lisbon ")).toEqual(["lisbon", "cafe"]);
    expect(searchTerms("trip plan　now")).toEqual(["trip", "plan", "now"]);
  });

  test("are none for white space or what no screen draws alone", () => {
    expect(searchTerms("   ")).toEqual([]);
    expect(searchTerms("​‍")).toEqual([]);
  });
});

describe("a message's words", () => {
  test("leave out a reply's quote, a block's syntax and Markdown's marks", () => {
    expect(searchWords("> Which flight?\n\nThe **early** one, see [the list](https://example.com/x)")).toBe("The early one, see the list");
    expect(searchWords("## Plan\nUse `npm`")).toBe("Plan\nUse npm");
    // Quote lines with nothing after them are no reply: the words stay.
    expect(searchWords("> just a quote")).toBe("> just a quote");
  });
});

describe("finding a message", () => {
  test("needs every word, in any order, as a whole word or a part of one", () => {
    expect(shown("Dinner at the café in Lisbon", "lisbon cafe")).toBe("Dinner at the [café] in [Lisbon]");
    expect(shown("Dinner at the café in Lisbon", "lisb")).toBe("Dinner at the café in [Lisb]on");
    expect(shown("Dinner at the café in Lisbon", "lisbon porto")).toBeUndefined();
    expect(shown("Dinner at the café in Lisbon", "   ")).toBeUndefined();
  });

  test("marks every place a word is, those that touch as one", () => {
    expect(shown("tea, then more tea", "tea")).toBe("[tea], then more [tea]");
    expect(shown("seashell", "sea shell")).toBe("[seashell]");
    expect(shown("Straße", "ss")).toBe("[Straß]e".replace("[Straß]", "Stra[ß]"));
  });

  test("shows the words as one line: white space as one space, no control character", () => {
    expect(shown("first line\n\n  second\tline\u0007 here ", "second")).toBe("first line [second] line here");
  });

  test("cuts a long message around the first word found, at a gap between words, with ellipses", () => {
    const before = Array.from({ length: 40 }, (_, index) => `w${index}`).join(" ");
    const after = Array.from({ length: 40 }, (_, index) => `z${index}`).join(" ");
    const found = findIn(searchWords(`${before} needle ${after}`), searchTerms("needle"));
    expect(found).toBeDefined();
    const excerpt = found?.excerpt ?? "";
    expect(excerpt.startsWith(ELLIPSIS)).toBe(true);
    expect(excerpt.endsWith(ELLIPSIS)).toBe(true);
    // Whole words at each edge: the first after the ellipsis and the last before it are words of the message.
    const words = excerpt.slice(1, -1).split(" ");
    expect(`${before} needle ${after}`.split(" ")).toEqual(expect.arrayContaining(words));
    expect(Array.from(excerpt).length).toBeLessThanOrEqual(EXCERPT_REACH + 2);
    const [start, end] = found?.marks[0] ?? [0, 0];
    expect(Array.from(excerpt).slice(start, end).join("")).toBe("needle");
    // The excerpt starts no more than 30 code points before the word.
    expect(start).toBeLessThanOrEqual(31);
  });

  test("moves the stretch back from the end, so a word near the end still shows a full excerpt", () => {
    const before = "a".repeat(200);
    const found = findIn(`${before} end`, ["end"]);
    expect(found?.excerpt).toBe(`${ELLIPSIS}${"a".repeat(EXCERPT_REACH - 4)} end`);
    expect(found?.marks).toEqual([[EXCERPT_REACH - 2, EXCERPT_REACH + 1]]);
  });

  test("counts code points, not UTF-16 units, in the excerpt and its marks", () => {
    const found = findIn("🦔🦔 hedgehog 🦔", ["hedgehog"]);
    expect(found).toEqual({ excerpt: "🦔🦔 hedgehog 🦔", marks: [[3, 11]] });
  });

  test("gives a hit the protocol takes, however wide the words and many the marks", () => {
    const words = `${"🦔a ".repeat(300)}`;
    const found = findIn(words, ["a"], { marks: MAX_SEARCH_MARKS });
    expect(found).toBeDefined();
    expect(found?.marks).toHaveLength(MAX_SEARCH_MARKS);
    const hit = { seq: 1, at: 0, from: "person", excerpt: found?.excerpt, marks: found?.marks };
    expect(searchHitSchema.safeParse(hit).success).toBe(true);
    expect(Array.from(found?.excerpt ?? "").length).toBeLessThanOrEqual(MAX_SEARCH_EXCERPT);
  });
});
