import { describe, expect, it } from "vitest";
import { codeEntry, countdown, letterEntry } from "./code-entry.ts";

describe("codeEntry", () => {
  it("reads a pasted code whole, whatever surrounds or splits it", () => {
    expect(codeEntry(" 123456", "").digits).toBe("123456");
    expect(codeEntry("123 456", "").digits).toBe("123456");
    expect(codeEntry("123-456\n", "").digits).toBe("123456");
  });

  it("keeps at most six digits", () => {
    expect(codeEntry("1234567", "").digits).toBe("123456");
  });

  it("sends a whole code as it arrives, and not before", () => {
    expect(codeEntry("12345", "1234").isNew).toBe(false);
    expect(codeEntry("123456", "12345").isNew).toBe(true);
    expect(codeEntry("123456", "").isNew).toBe(true);
  });

  it("never sends the same six digits twice (a seventh keystroke)", () => {
    expect(codeEntry("1234567", "123456")).toEqual({ digits: "123456", isNew: false });
  });

  it("sends a different whole code (a second paste)", () => {
    expect(codeEntry("654321", "123456").isNew).toBe(true);
  });
});

describe("letterEntry", () => {
  it("keeps up to eight letters in capitals, and sends a whole code as it arrives", () => {
    expect(letterEntry("bcdf", "")).toEqual({ letters: "BCDF", digit: false, isNew: false });
    expect(letterEntry("bcdf-ghjk", "BCDFGHJ")).toEqual({ letters: "BCDFGHJK", digit: false, isNew: true });
    expect(letterEntry(" BCDF GHJK\n", "")).toEqual({ letters: "BCDFGHJK", digit: false, isNew: true });
    expect(letterEntry("BCDFGHJKM", "BCDFGHJK")).toEqual({ letters: "BCDFGHJK", digit: false, isNew: false, refused: "long" });
  });

  it("keeps a letter outside the alphabet where it was typed, sends no code holding one, and says why once all eight are in", () => {
    expect(letterEntry("ABCD", "")).toEqual({ letters: "ABCD", digit: false, isNew: false });
    expect(letterEntry("ABCDEFGH", "")).toEqual({ letters: "ABCDEFGH", digit: false, isNew: false, refused: "outside" });
    expect(letterEntry("bcdfghjl", "")).toEqual({ letters: "BCDFGHJL", digit: false, isNew: false, refused: "outside" });
  });

  it("never cuts a code out of a longer text: more than eight letters at once leave the field as it was", () => {
    for (const text of ["BCDFGHJKM", "bcdf-ghjk-m", "code BCDFGHJK", "SYNC BCDFGHJK", "BCDFGHJKBCDFGHJK"]) {
      expect(letterEntry(text, "BC"), text).toEqual({ letters: "BC", digit: false, isNew: false, refused: "long" });
    }
  });

  it("sends a code copied with the marks around it, and one pasted after full wells that hold a wrong one", () => {
    for (const text of ["BCDF-GHJK.", '"BCDF-GHJK"', "(bcdf-ghjk),", "BCDF.GHJK"]) {
      expect(letterEntry(text, ""), text).toEqual({ letters: "BCDFGHJK", digit: false, isNew: true });
    }
    expect(letterEntry("ABCDEFGHBCDF-GHJK", "ABCDEFGH")).toEqual({ letters: "BCDFGHJK", digit: false, isNew: true });
    expect(letterEntry("ABCDEFGHBCDF-GHJL", "ABCDEFGH")).toEqual({ letters: "ABCDEFGH", digit: false, isNew: false, refused: "long" });
    expect(letterEntry("ABCDEFGHBCDF-GHJ1", "ABCDEFGH")).toEqual({ letters: "", digit: true, isNew: false });
  });

  it("drops a text holding a digit of any script whole: nothing of it is kept", () => {
    for (const text of ["1", "BCDFGHJ1", "123456", "BCDF-1234", "１２３４５６", "١٢٣٤٥٦", "BCDFGHJ²"]) {
      expect(letterEntry(text, "BCDFGHJ"), text).toEqual({ letters: "", digit: true, isNew: false });
    }
  });

  it("leaves the digit field's reading as it was", () => {
    expect(codeEntry("BCDF-GHJK", "")).toEqual({ digits: "", isNew: false });
  });
});

describe("countdown", () => {
  it("reads minutes and two-digit seconds", () => {
    expect(countdown(30)).toBe("0:30");
    expect(countdown(5)).toBe("0:05");
    expect(countdown(90)).toBe("1:30");
  });

  it("never reads below zero", () => {
    expect(countdown(0)).toBe("0:00");
    expect(countdown(-3)).toBe("0:00");
  });
});
