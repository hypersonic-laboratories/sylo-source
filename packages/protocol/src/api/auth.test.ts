// A standalone server's sign-in codes: letters only, so a code holding a digit, which is Sylo's own service's kind, is never read as one.
import { describe, expect, it } from "vitest";
import {
  emailVerifyBodySchema,
  holdsDigit,
  isLetterCode,
  LETTER_CODE_ALPHABET,
  LETTER_CODE_LENGTH,
  letterVerifyBodySchema,
  readLetterCode,
  shownLetterCode,
  verifyBodySchemas,
} from "./auth.ts";

const CHALLENGE = "AAAAAAAAAAAAAAAAAAAAAA";

describe("the letter code's alphabet", () => {
  it("is 20 upper-case consonants, none twice, with no vowel and no letter that reads as another or as a digit", () => {
    const letters = [...LETTER_CODE_ALPHABET];
    expect(letters).toHaveLength(20);
    expect(new Set(letters).size).toBe(letters.length);
    expect(letters.filter((letter) => !/^[A-Z]$/.test(letter))).toEqual([]);
    expect(letters.filter((letter) => "AEIOULO".includes(letter))).toEqual([]);
    expect(letters).toEqual([...letters].sort());
  });

  it("makes over 2^34 codes of 8 letters, shown in two groups of four", () => {
    expect(LETTER_CODE_LENGTH).toBe(8);
    expect(LETTER_CODE_ALPHABET.length ** LETTER_CODE_LENGTH).toBeGreaterThan(2 ** 34);
    expect(shownLetterCode("BCDFGHJK")).toBe("BCDF-GHJK");
  });
});

describe("a typed letter code", () => {
  it("is read in lower case or upper, with spaces or a hyphen of any form between its letters", () => {
    for (const typed of [
      "BCDFGHJK",
      "bcdfghjk",
      "BCDF-GHJK",
      "bcdf-ghjk",
      " BCDF GHJK\n",
      "BC DF GH JK",
      ...[0x2011, 0x2013, 0x00a0].map((between) => `BCDF${String.fromCodePoint(between)}GHJK`),
    ]) {
      expect(readLetterCode(typed), JSON.stringify(typed)).toBe("BCDFGHJK");
    }
  });

  it("is never read from text holding a digit, of any script, whatever else it holds", () => {
    const digits = [
      "123456",
      "BC123456",
      "BCDF-1234",
      "BCDFGHJ1",
      "BCDFGHJK1",
      "１２３４５６",
      "BCDFGHJ１",
      "١٢٣٤٥٦",
      "BCDFGHJ٣",
      "۱۲۳۴۵۶",
      "१२३४५६",
      "BCDFGHJ²",
      "BCDFGHJ①",
      // biome-ignore lint/security/noSecrets: a letter code with a mathematical bold digit, which only looks random to the check.
      "BCDFGHJ\u{1d7cf}",
    ];
    for (const typed of digits) {
      expect(holdsDigit(typed), typed).toBe(true);
      expect(readLetterCode(typed), typed).toBeUndefined();
    }
  });

  it("is not read from any other text: a letter outside the alphabet, a letter of another script, another length, other marks", () => {
    for (const typed of [
      "",
      "BCDFGHJ",
      "BCDFGHJKM",
      "ABCDFGHJ",
      "BCDFGHJL",
      "BCDFGHJO",
      "BCDFGHJＫ",
      "BCDFGHJК",
      "BCDF:GHJK",
      "BCDF.GHJK",
      "code BCDFGHJK",
      "BCDFGHJß",
    ]) {
      expect(readLetterCode(typed), typed).toBeUndefined();
    }
    expect(holdsDigit("BCDF-GHJK")).toBe(false);
  });
});

describe("the verify bodies", () => {
  const takes = (schema: { safeParse(value: unknown): { success: boolean } }, code: string) => schema.safeParse({ challenge: CHALLENGE, code }).success;

  it("take each kind's code alone: digits for every deployment but a standalone server, and that server's letters as they are sent", () => {
    expect(verifyBodySchemas).toEqual({ digits: emailVerifyBodySchema, letters: letterVerifyBodySchema });
    expect([takes(emailVerifyBodySchema, "123456"), takes(emailVerifyBodySchema, "BCDFGHJK")]).toEqual([true, false]);
    for (const code of ["123456", "BCDFGHJ1", "BCDF-GHJK", "bcdfghjk", "ABCDEFGH", "１２３４５６", "BCDFGHJ"]) {
      expect(takes(letterVerifyBodySchema, code), code).toBe(false);
    }
    expect(takes(letterVerifyBodySchema, "BCDFGHJK")).toBe(true);
    expect(isLetterCode("BCDFGHJK")).toBe(true);
  });
});
