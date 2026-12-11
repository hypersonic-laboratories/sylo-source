import { describe, expect, test } from "vitest";
import { fileNameOf, isFileName, isFilePath } from "./files.ts";

const BIDI = ["\u061C", "\u200E", "\u200F", "\u202A", "\u202B", "\u202C", "\u202D", "\u202E", "\u2066", "\u2067", "\u2068", "\u2069"];

describe("a file's name (rule 768)", () => {
  test("refuses every bidirectional control, in a name and in a folder", () => {
    for (const control of BIDI) {
      expect(isFileName(`tax${control}fdp.exe`)).toBe(false);
      expect(isFilePath(`Taxes/20${control}25`)).toBe(false);
    }
    expect(isFileName("tax-return.pdf")).toBe(true);
  });

  test("strips them when it makes a name from any text, and joins what they parted", () => {
    for (const control of BIDI) {
      expect(fileNameOf(`tax${control}return.pdf`)).toBe("taxreturn.pdf");
    }
    expect(fileNameOf(BIDI.join(""))).toBeUndefined();
  });
});

describe("a file's name holds no format character, nor `.`, `..` or a run of spaces (rule 768)", () => {
  const formatCharacters = ["\u{E0041}", "\u{E007F}", "\u200B", "\u200C", "\u200D", "\u2060", "\u2064", "\uFEFF", "\u00AD"];

  test("refuses each, and fileNameOf drops each", () => {
    for (const character of formatCharacters) {
      expect(isFileName(`tax${character}return.pdf`)).toBe(false);
      expect(isFilePath(`Taxes/20${character}25`)).toBe(false);
      expect(fileNameOf(`tax${character}return.pdf`)).toBe("taxreturn.pdf");
    }
    expect(fileNameOf(formatCharacters.join(""))).toBeUndefined();
  });

  test("refuses dots, doubled spaces and a name fileNameOf would change", () => {
    for (const name of [".", "..", "a  b", "a b", "a\tb", ""]) {
      expect(isFileName(name)).toBe(false);
    }
    expect(isFileName("a b")).toBe(true);
    expect(isFileName("...")).toBe(true);
    expect(isFileName("éclair")).toBe(true);
  });
});
