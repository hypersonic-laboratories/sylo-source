// The codes a deployment draws: 6 digits, or on a standalone server 8 letters of its alphabet (backend API spec, rule 228).
import { CODE_DIGITS, LETTER_CODE_ALPHABET, LETTER_CODE_LENGTH } from "@sylo/protocol/api/auth";
import { describe, expect, it } from "vitest";
import { drawCode } from "./email-codes.ts";

/** The characters seen at each place over `draws`. */
function seenAt(draws: readonly string[], length: number): string[] {
  return Array.from({ length }, (_, place) => [...new Set(draws.map((code) => code[place]))].sort().join(""));
}

describe("drawCode", () => {
  it("draws 6 digits, any digit in any place", () => {
    const draws = Array.from({ length: 2000 }, () => drawCode("digits"));
    expect(draws.filter((code) => !/^[0-9]{6}$/.test(code))).toEqual([]);
    expect(seenAt(draws, CODE_DIGITS)).toEqual(Array(CODE_DIGITS).fill("0123456789"));
  });

  it("draws 8 letters of the alphabet alone, any of them in any place, and no digit", () => {
    const draws = Array.from({ length: 4000 }, () => drawCode("letters"));
    expect(draws.filter((code) => code.length !== LETTER_CODE_LENGTH || /[^A-Z]/.test(code))).toEqual([]);
    expect(seenAt(draws, LETTER_CODE_LENGTH)).toEqual(Array(LETTER_CODE_LENGTH).fill([...LETTER_CODE_ALPHABET].sort().join("")));
  });

  it("draws a new code each time", () => {
    const draws = Array.from({ length: 1000 }, () => drawCode("letters"));
    expect(new Set(draws).size).toBe(draws.length);
  });
});
