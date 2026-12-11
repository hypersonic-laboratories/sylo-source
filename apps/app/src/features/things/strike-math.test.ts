import { describe, expect, test } from "vitest";

import { sameLines, strikeable, strikeTop, strikeTopInGlyphs } from "./strike-math";

describe("a struck title's strike", () => {
  test("goes through the middle of the small letters of a 17 on 22 line, 1 pt thick", () => {
    // Inter: the glyph box (1.21 em) is centred in the 22 pt line, and the x-height's middle is 0.696 em under its top
    expect(strikeTop(0, 22, 17)).toBeCloseTo(12.03, 1);
    // the same line read from the glyphs' own box, as the web reads it
    expect(strikeTopInGlyphs(0.71, 17)).toBeCloseTo(strikeTop(0, 22, 17), 1);
    // it follows the system's text size: twice the size, twice as far down
    expect(strikeTop(0, 44, 34)).toBeCloseTo(2 * strikeTop(0, 22, 17) + 0.5, 1);
  });

  test("an empty line is not struck, and a measure that changes nothing to the eye is the same", () => {
    expect(strikeable({ x: 0, y: 0, width: 0.4 })).toBe(false);
    expect(strikeable({ x: 0, y: 0, width: 80 })).toBe(true);
    expect(sameLines([{ x: 0, y: 12, width: 80 }], [{ x: 0.2, y: 12.1, width: 80.3 }])).toBe(true);
    expect(sameLines([{ x: 0, y: 12, width: 80 }], [{ x: 0, y: 12, width: 120 }])).toBe(false);
    expect(sameLines(null, [])).toBe(false);
  });
});
