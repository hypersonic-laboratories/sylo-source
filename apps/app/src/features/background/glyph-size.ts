/**
 * The header's two glass circles carry one glyph each, and the glyphs read as a pair only when their optical size and stroke match: the left
 * circle's menu bars (a Material symbol drawn in an 18 dp box, ink 18 of its 24 units wide, a 1.5 dp stroke), the right circle's checklist
 * (TaskGlyph, ink 18.6 of its 24 units wide, 1.8 units of stroke). At 28 dp the checklist was 21.7 dp wide and 2.1 dp thick beside bars
 * 13.7 dp wide and 1.5 dp thick (measured on Android), and read as the louder of the two; at 20 dp it is 15.5 dp wide and 1.5 dp thick.
 */
export const MENU_GLYPH = { box: 18, inkUnits: 18, stroke: 1.5 } as const;

/** TaskGlyph's own drawing, in its 24 unit box: its stroke, and how far its lines reach (centre to centre, before the stroke is added). */
export const TASK_GLYPH_UNITS = { box: 24, stroke: 1.8, reachWidth: 16.8, reachHeight: 13.9 } as const;

/** The checklist glyph's box in the header circle, in dp. */
export const TASKS_GLYPH_BOX = 20;

/** What a TaskGlyph of `box` dp measures on screen, in dp. */
export function taskGlyphInk(box: number): { width: number; height: number; stroke: number } {
  const k = box / TASK_GLYPH_UNITS.box;
  const { stroke, reachWidth, reachHeight } = TASK_GLYPH_UNITS;
  return { width: (reachWidth + stroke) * k, height: (reachHeight + stroke) * k, stroke: stroke * k };
}
