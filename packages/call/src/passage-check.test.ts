import { describe, expect, it } from "vitest";
import { VOICE_PASSAGE } from "./passage.ts";
import { heardPassage, PASSAGE_OVERLAP, passageOverlap, passageWords } from "./passage-check.ts";

describe("the passage check", () => {
  it("folds case, quotes, punctuation and small numbers the same way on both sides", () => {
    expect(passageWords("Hi, it’s me. Around 9?")).toEqual(["hi", "its", "me", "around", "nine"]);
    expect(passageWords("HI IT'S ME AROUND NINE")).toEqual(["hi", "its", "me", "around", "nine"]);
  });

  it("takes the passage as heard, with a few words wrong, dropped or added", () => {
    expect(passageOverlap(VOICE_PASSAGE)).toBe(1);
    const heard =
      "Hi it's me. I'm calling about the appointment next Thursday. Could we move it to the morning, around 9? If that doesn't work Friday afternoon is fine. Thanks so much, uh, for your help and have a great rest of the day.";
    expect(passageOverlap(heard)).toBeGreaterThanOrEqual(PASSAGE_OVERLAP);
    expect(heardPassage(heard)).toBe(true);
  });

  it("refuses something else, silence, or a few of its words", () => {
    expect(heardPassage("")).toBe(false);
    expect(heardPassage("The quick brown fox jumps over the lazy dog, again and again, for half a minute.")).toBe(false);
    expect(heardPassage("Hi, it's me. I'm calling about the appointment next Thursday.")).toBe(false);
    // The passage's words out of order are not the passage read.
    expect(heardPassage(passageWords(VOICE_PASSAGE).reverse().join(" "))).toBe(false);
  });
});
