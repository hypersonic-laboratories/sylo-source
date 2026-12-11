// The shapes of a take and of the person's custom words, the cutting of a take into parts, and the judging of a transcript (rules 522, 531, 538).
import { describe, expect, it } from "vitest";
import {
  cleanedWord,
  customWordsSchema,
  joinTake,
  MAX_CUSTOM_WORD,
  MAX_CUSTOM_WORDS,
  MAX_VOICE_BYTES,
  nothingHeard,
  QUIET_PEAK,
  SHORT_TAKE_MS,
  SILENT_PEAK,
  splitTake,
  VOICE_PART_BYTES,
  wordKey,
  wordsProblem,
} from "./voice.ts";

const bytes = (size: number): Uint8Array => Uint8Array.from({ length: size }, (_, at) => (at * 7 + 3) & 0xff);

describe("cutting a take", () => {
  it("cuts at 65536 bytes and puts back exactly what it cut", () => {
    for (const size of [1, VOICE_PART_BYTES - 1, VOICE_PART_BYTES, VOICE_PART_BYTES + 1, 150_000, MAX_VOICE_BYTES]) {
      const whole = bytes(size);
      const parts = splitTake(whole);
      expect(parts?.length).toBe(Math.ceil(size / VOICE_PART_BYTES));
      expect(parts?.slice(0, -1).every((part) => part.length === VOICE_PART_BYTES)).toBe(true);
      // Compared byte by byte here: toEqual walks a typed array through its generic equality, about 4 s for the 1.5 MB take alone.
      const joined = joinTake(parts ?? []);
      expect(joined.length).toBe(size);
      expect(joined.findIndex((byte, at) => byte !== whole[at])).toBe(-1);
    }
  }, 30_000);

  it("cuts nothing that is empty or longer than a take may be", () => {
    expect(splitTake(new Uint8Array(0))).toBeUndefined();
    expect(splitTake(new Uint8Array(MAX_VOICE_BYTES + 1))).toBeUndefined();
  });
});

describe("custom words", () => {
  it("keep a word with the ways it is heard, and compare words without case or extra white space", () => {
    expect(customWordsSchema.safeParse([{ word: "Sylo", heard: ["silo", "sigh low"] }, { word: "quoll" }]).success).toBe(true);
    expect(wordKey("  Hyper   ROUTER ")).toBe("hyper router");
    expect(cleanedWord("  Hyper \n router ")).toBe("Hyper router");
  });

  it("refuse a word twice whatever its case, too many words, too long a word, and a word that is not one line", () => {
    expect(wordsProblem([{ word: "Sylo" }, { word: "sylo" }])).toBe("twice");
    expect(wordsProblem(Array.from({ length: MAX_CUSTOM_WORDS + 1 }, (_, at) => ({ word: `w${at}` })))).toBe("too_many");
    expect(wordsProblem(Array.from({ length: MAX_CUSTOM_WORDS }, (_, at) => ({ word: `w${at}` })))).toBeUndefined();
    expect(wordsProblem([{ word: "x".repeat(MAX_CUSTOM_WORD + 1) }])).toBe("invalid");
    expect(wordsProblem([{ word: "x".repeat(MAX_CUSTOM_WORD) }])).toBeUndefined();
    expect(wordsProblem([{ word: "two\nlines" }])).toBe("invalid");
    expect(wordsProblem([{ word: " padded" }])).toBe("invalid");
    expect(wordsProblem([{ word: "hidden‮text" }])).toBe("invalid");
    expect(wordsProblem([{ word: "Sylo", heard: [] }])).toBe("invalid");
    expect(wordsProblem([{ word: "Sylo", heard: ["a", "b", "c", "d", "e", "f"] }])).toBe("invalid");
  });
});

describe("nothing heard", () => {
  it("is no words at all: empty, punctuation, brackets that stand for a sound", () => {
    for (const text of ["", "   ", ".", "....", " . ", "(...)", "!?"]) {
      expect(nothingHeard(text)).toBe(true);
    }
    expect(nothingHeard("Remind me to call the dentist")).toBe(false);
  });

  it("cannot tell an invented line from a said one without the meter", () => {
    expect(nothingHeard("Thank you.")).toBe(false);
    expect(nothingHeard("Thank you.", { durationMs: 4000, peak: 0.7, metered: false })).toBe(false);
  });

  it("judges a known silence line by the level alone when there is a meter, and by the length when there is none", () => {
    expect(nothingHeard("Thank you.", { durationMs: 4000, peak: QUIET_PEAK - 0.01, metered: true })).toBe(true);
    expect(nothingHeard("Thank you.", { durationMs: 4000, peak: QUIET_PEAK, metered: true })).toBe(false);
    expect(nothingHeard("Thank you.", { durationMs: SHORT_TAKE_MS - 1, peak: 0.9, metered: true })).toBe(false);
    expect(nothingHeard("Thank you.", { durationMs: SHORT_TAKE_MS - 1, peak: 0, metered: false })).toBe(true);
    expect(nothingHeard("Thank you.", { durationMs: SHORT_TAKE_MS, peak: 0, metered: false })).toBe(false);
    expect(nothingHeard("Remind me to call the dentist", { durationMs: 4000, peak: SILENT_PEAK - 0.01, metered: true })).toBe(true);
    expect(nothingHeard("Remind me to call the dentist", { durationMs: 4000, peak: SILENT_PEAK, metered: true })).toBe(false);
    expect(nothingHeard("Remind me to call the dentist", { durationMs: 900, peak: 0.9, metered: true })).toBe(false);
  });

  it("compares a known line without case, punctuation or apostrophes", () => {
    expect(nothingHeard("THANK YOU!!", { durationMs: 4000, peak: 0.2, metered: true })).toBe(true);
    expect(nothingHeard("[Music]", { durationMs: 4000, peak: 0.2, metered: true })).toBe(true);
  });
});
