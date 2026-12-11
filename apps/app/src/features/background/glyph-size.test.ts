import { describe, expect, it } from "vitest";

import { MENU_GLYPH, TASKS_GLYPH_BOX, taskGlyphInk } from "./glyph-size";

describe("the header's two glyphs", () => {
  const menuWidth = (MENU_GLYPH.box * MENU_GLYPH.inkUnits) / 24;

  it("draw the checklist at the optical size of the menu bars, not the 28 dp that made it the louder of the two", () => {
    const now = taskGlyphInk(TASKS_GLYPH_BOX);
    // within a fifth of the bars' width (the checklist is two rows to the bars' three lines, so a hair wider reads level), never the old size
    expect(now.width / menuWidth).toBeGreaterThan(0.9);
    expect(now.width / menuWidth).toBeLessThan(1.2);
    expect(taskGlyphInk(28).width / menuWidth).toBeGreaterThan(1.5);
  });

  it("keep the same stroke, to a tenth of a dp", () => {
    expect(Math.abs(taskGlyphInk(TASKS_GLYPH_BOX).stroke - MENU_GLYPH.stroke)).toBeLessThan(0.1);
  });

  it("sit in the 44 dp circle with room to spare", () => {
    expect(taskGlyphInk(TASKS_GLYPH_BOX).width).toBeLessThan(44 / 2);
  });
});
