/**
 * The string the Hub draws for what an app said of itself: the label first, then the app's words whole between one first-strong isolate pair. Each fails when a word is
 * cut, when a bidi control of the app's reaches the drawn string, or when the label can be moved behind the words.
 */
import { describe, expect, it } from "vitest";

import { saysText } from "./words";

const FSI = "\u2068";
const PDI = "\u2069";
const BIDI = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/gu;

/** The words of a drawn line: what sits between our one isolate pair. */
function wordsOf(drawn: string): string {
  return drawn.slice(drawn.indexOf(FSI) + 1, drawn.lastIndexOf(PDI));
}

describe("saysText", () => {
  it("puts the label first, a space, then the words between exactly one first-strong isolate and one pop", () => {
    const drawn = saysText("Meeting notes", "Checked 3 feeds");
    expect(drawn).toBe(`Meeting notes says: ${FSI}Checked 3 feeds${PDI}`);
    expect(drawn.split(FSI)).toHaveLength(2);
    expect(drawn.split(PDI)).toHaveLength(2);
  });

  it("removes every bidi control from the app's words, so only our isolate pair is in the drawn string", () => {
    const hostile = "a\u202eb\u2066c\u2069d\u200fe\u202ef\u061cg\u200bh\u2068i\u2069 Tail";
    const drawn = saysText("Notes", hostile);
    expect(wordsOf(drawn)).toBe("abcdefghi Tail");
    expect(drawn.match(BIDI)).toEqual([FSI, PDI]);
    // the label cannot be reordered by an override that is never closed
    expect(drawn.startsWith("Notes says: ")).toBe(true);
  });

  it("keeps the words whole in every direction mix, at the 80 code point limit", () => {
    const arabic = "ع".repeat(80);
    const mixes = [
      arabic,
      `Checked ${"ع".repeat(72)}`,
      `Checked ${"ש".repeat(72)}`,
      "مرحبا Checked 3 feeds",
      "שלום עולם",
      "😀".repeat(80),
      "e\u0301".repeat(40),
    ];
    for (const words of mixes) {
      expect(wordsOf(saysText("Meeting notes", words))).toBe(words);
    }
    expect([...wordsOf(saysText("Meeting notes", arabic))]).toHaveLength(80);
  });

  it("keeps a combining mark with its letter and a surrogate pair in one piece", () => {
    expect(wordsOf(saysText("T", "e\u0301 \u{1F600} ok"))).toBe("e\u0301 \u{1F600} ok");
  });
});
