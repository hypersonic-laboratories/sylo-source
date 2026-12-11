import { describe, expect, it } from "vitest";

import { digitsOf, FIGURE_SPACE, MIN_DIGITS, markerParts, markerStyle, markerText } from "./list-marker.ts";

/** The type sizes a message is set at: 13 pt up to the largest accessibility size (body 17 at 3.57x is 61 pt). */
const SIZES = [13, 15, 16, 17, 19, 22, 28, 34, 48, 61];
const MARKERS = ["1.", "9.", "10.", "36.", "99.", "100.", "144."];

describe("a numbered marker", () => {
  it("has no width of its own, so nothing can squeeze it into wrapping: it is a one-line item that never shrinks", () => {
    for (const size of SIZES) {
      const style = markerStyle(true, size);
      expect(style).not.toHaveProperty("width");
      expect(style).not.toHaveProperty("minWidth");
      expect(style.flexShrink).toBe(0);
      // the gap after it is on the words' side whichever way the text runs (a `marginRight` would be the wrong side of a right-to-left list on the web)
      expect(style).toMatchObject({ marginEnd: 4 });
      expect(style).not.toHaveProperty("marginRight");
      expect(style).not.toHaveProperty("textAlign");
    }
  });

  it("is padded with figure spaces to two digits, so one and two digits are one column in any face at any size", () => {
    expect(markerText("1.", true)).toBe(`${FIGURE_SPACE}1.`);
    expect(markerText("9.", true)).toBe(`${FIGURE_SPACE}9.`);
    expect(markerText("10.", true)).toBe("10.");
    expect(markerText("36.", true)).toBe("36.");
    expect(markerText("99.", true)).toBe("99.");
    // the figure space is U+2007, the space a face sets as wide as its digits
    expect(FIGURE_SPACE.codePointAt(0)).toBe(0x2007);
    const cells = (m: string) => [...markerText(m, true)].filter((c) => c === FIGURE_SPACE || /\d/.test(c)).length;
    for (const m of ["1.", "2.", "9.", "10.", "36.", "99."]) expect(cells(m), m).toBe(MIN_DIGITS);
  });

  it('keeps the padding apart from the marker, so only the padding can be made non-selectable: a copied list carries "1.", never a figure space before it', () => {
    expect(markerParts("1.", true)).toEqual({ pad: FIGURE_SPACE, marker: "1." });
    expect(markerParts("12.", true)).toEqual({ pad: "", marker: "12." });
    expect(markerParts("\u2022", false)).toEqual({ pad: "", marker: "\u2022" });
  });

  it("grows by a digit for a third digit instead of wrapping, and is never cut short", () => {
    expect(markerText("100.", true)).toBe("100.");
    expect(markerText("144.", true)).toBe("144.");
    for (const m of MARKERS) {
      // the text is the marker, whole, behind its padding
      expect(markerText(m, true).endsWith(m)).toBe(true);
      expect(markerText(m, true).replaceAll(FIGURE_SPACE, "")).toBe(m);
      expect(digitsOf(m)).toBe(m.length - 1);
    }
  });

  it("is the same at every type size (the column is the text itself, so it follows the face, the size and the person's text scale on its own)", () => {
    for (const size of SIZES) expect(markerStyle(true, size)).toEqual(markerStyle(true, SIZES[0]));
  });
});

describe("a bullet", () => {
  it("is its glyph, with one glyph's room that grows with the type, never shrunk", () => {
    for (const size of SIZES) {
      const style = markerStyle(false, size);
      expect(markerText("•", false)).toBe("•");
      expect(style).toMatchObject({ flexShrink: 0, marginEnd: 0 });
      expect(style).not.toHaveProperty("textAlign");
      expect(style.minWidth).toBeGreaterThanOrEqual(Math.ceil(size));
    }
    expect(markerStyle(false, 34).minWidth).toBeGreaterThan(markerStyle(false, 17).minWidth ?? 0);
  });
});
