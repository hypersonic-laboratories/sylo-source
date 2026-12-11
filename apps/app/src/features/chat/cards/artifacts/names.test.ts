import { describe, expect, test } from "vitest";
import { fileName } from "./names";
import { pagesFor, previewWords } from "./wire";

describe("fileName", () => {
  test("a readable name with its extension", () => {
    expect(fileName("AI dev laptops 2026 comparison", "md")).toBe("AI dev laptops 2026 comparison.md");
  });
  test("what a file system refuses is dropped", () => {
    expect(fileName('Q3: plans/notes <draft> "final"?', "pdf")).toBe("Q3 plansnotes draft final.pdf");
  });
  test("a word-cut title keeps its ellipsis and never ends on half an emoji", () => {
    expect(fileName("A long title cut at a word…", "md")).toBe("A long title cut at a word….md");
    const cut = fileName(`${"a".repeat(79)}\u{1F600}`, "md");
    expect(cut).toBe(`${"a".repeat(79)}.md`);
  });
  test("a title of nothing but those is still a file", () => {
    expect(fileName("???", "md")).toBe("Document.md");
  });
});

describe("pagesFor", () => {
  test("a page is about 3000 bytes, and a document is at least one", () => {
    expect(pagesFor(0)).toBe(1);
    expect(pagesFor(3000)).toBe(1);
    expect(pagesFor(3001)).toBe(2);
    expect(pagesFor(5211)).toBe(2);
  });
});

describe("previewWords", () => {
  test("a card's page does not repeat the title the document opens with", () => {
    expect(previewWords("Quarterly expenses", "Quarterly expenses Travel: $4,212.80")).toBe("Travel: $4,212.80");
    expect(previewWords("Quarterly expenses", "quarterly expenses: Travel")).toBe("Travel");
  });
  test("an excerpt is read as plain words: marks and structure are gone", () => {
    expect(
      previewWords(
        "Lisbon trip plan",
        "# Lisbon trip plan\n\nFour nights, **one bag** each. See [the map](https://example.com).\n\n- Friday: Alfama\n- [x] Book",
      ),
    ).toBe("Four nights, one bag each. See the map. Friday: Alfama Book");
    expect(previewWords("T", "| A | B |\n| --- | --- |\n| 1 | 2 |")).toBe("A B 1 2");
  });
  test("an excerpt that opens otherwise is kept whole", () => {
    expect(previewWords("AI dev laptops 2026 comparison", "The 5 best laptops for AI developers")).toBe("The 5 best laptops for AI developers");
  });
});
