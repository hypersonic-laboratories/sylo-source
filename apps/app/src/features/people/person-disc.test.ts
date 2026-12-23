import { describe, expect, it } from "vitest";
import { initialsOf, PERSON_FILLS, PERSON_INK, personFill } from "./person-disc";

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe("a person's disc", () => {
  it.each([
    ["Sam", "S"],
    ["Sam Lee", "SL"],
    ["  mary  jane   o’neil ", "MO"],
    ["Élodie", "É"],
    ["E\u0301lodie", "É"],
    ["ßara", "S"],
    ["김하늘", "김"],
    ["🦊 Sam", "S"],
    ["(Sam) 2", "S2"],
    ["𝒮am", "𝒮"],
  ])("%s is %s", (name, initials) => {
    expect(initialsOf(name)).toBe(initials);
  });

  it("has no initials for a name with no letter, or no name", () => {
    for (const name of [undefined, "", "   ", "🦊", "…"]) expect(initialsOf(name)).toBeUndefined();
  });

  it("keeps a person's gradient, and spreads people over all of them", () => {
    expect(personFill("acct-1")).toBe(personFill("acct-1"));
    const used = new Set(Array.from({ length: 200 }, (_, i) => personFill(`acct-${i}`)));
    expect(used.size).toBe(PERSON_FILLS.length);
  });

  it("reads: ink is 4.5:1 or better on both ends of every gradient", () => {
    for (const fill of PERSON_FILLS.flat()) {
      expect((luminance(fill) + 0.05) / (luminance(PERSON_INK) + 0.05), fill).toBeGreaterThanOrEqual(4.5);
    }
  });
});
