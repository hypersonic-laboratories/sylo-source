// What a picture of a page blacks out (the browser-box spec, rule 183): the boxes of text fields that hold anything, and of the text the text read would
// mask, found in the text of the page as a whole.
import { describe, expect, it } from "vitest";
import { allCovered, type Box, coverFor, readScanned, type Scanned } from "./cover.ts";
import { maskedRanges } from "./mask.ts";

const box = (x: number, y = 0): Box => [x, y, 100, 20];

describe("the stretches of a text that mask would replace", () => {
  it("are those of a card number, a code near its word and a token", () => {
    // biome-ignore lint/security/noSecrets: made up for the test, which the masking must catch.
    const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const text = `Card 4242 4242 4242 4242 expires soon. Your code is 482913. Key ${token} done`;
    expect(maskedRanges(text).map(([from, to]) => text.slice(from, to))).toEqual(["4242 4242 4242 4242", "482913", token]);
  });

  it("are none in a text with nothing to hide, and some in one a read would mask", () => {
    expect(maskedRanges("Book a table for 4 on Friday at 7:30")).toEqual([]);
    const text = "Pin 1234 and 4111 1111 1111 1111";
    expect(maskedRanges(text).length).toBeGreaterThan(0);
  });
});

describe("the boxes to cover in a frame", () => {
  const scanned: Scanned = {
    fields: [box(10, 100)],
    texts: [
      ["Hello there", [box(0)]],
      ["4242 4242", [box(0, 20)]],
      ["4242 4242", [box(0, 40)]],
      ["Your code is", [box(0, 60)]],
      ["482913", [box(0, 80)]],
    ],
  };

  it("are the filled fields, and the boxes of each run of text the masker reaches, a number set in several runs among them", () => {
    const boxes = coverFor(scanned, { x: 5, y: 7 });
    expect(boxes).toContainEqual([15, 107, 100, 20]);
    expect(boxes).toContainEqual([5, 27, 100, 20]);
    expect(boxes).toContainEqual([5, 47, 100, 20]);
    expect(boxes).not.toContainEqual([5, 67, 100, 20]);
    expect(boxes).toContainEqual([5, 87, 100, 20]);
    expect(boxes).not.toContainEqual([5, 7, 100, 20]);
  });

  it("are none for a page of plain words", () => {
    expect(coverFor({ fields: [], texts: [["Hello there", [box(0)]]] }, { x: 0, y: 0 })).toEqual([]);
  });

  it("are none for a calendar's day numbers, each its own run, and still a card's set one group a run", () => {
    const month: Scanned = { fields: [], texts: Array.from({ length: 30 }, (_, at) => [String(at + 1), [box(at * 10)]] as const) };
    expect(coverFor(month, { x: 0, y: 0 })).toEqual([]);
    const card: Scanned = { fields: [], texts: ["4111", "1111", "1111", "1111"].map((group, at) => [group, [box(at * 100)]] as const) };
    expect(coverFor(card, { x: 0, y: 0 })).toEqual([box(0), box(100), box(200), box(300)]);
  });

  it("are each digit's box of a card a live preview draws one digit an element", () => {
    const digits = [..."4111111111111111"];
    const preview: Scanned = { fields: [], texts: digits.map((digit, at) => [digit, [box(at * 10)]] as const) };
    expect(coverFor(preview, { x: 0, y: 0 })).toEqual(digits.map((_, at) => box(at * 10)));
  });
});

describe("a scan read back", () => {
  it("is taken only in the shape the scan writes", () => {
    expect(readScanned({ fields: [[1, 2, 3, 4]], texts: [["a", [[1, 2, 3, 4]]]] })).toEqual({ fields: [[1, 2, 3, 4]], texts: [["a", [[1, 2, 3, 4]]]] });
    expect(readScanned(undefined)).toBeUndefined();
    expect(readScanned({ fields: [[1, 2, 3]], texts: [] })).toBeUndefined();
    expect(readScanned({ fields: [], texts: [["a", [[1, 2, "x", 4]]]] })).toBeUndefined();
  });

  it("is held to be covered only while every later box lies inside one that was", () => {
    expect(allCovered([box(0)], [box(0)])).toBe(true);
    expect(allCovered([[1, 1, 98, 18]], [box(0)])).toBe(true);
    expect(allCovered([box(0, 300)], [box(0)])).toBe(false);
  });
});
