/**
 * Where a struck title's strike goes, as numbers (./StrikeTitle.tsx draws it, ./strike-lines.ts and ./strike-lines.web.ts read the lines). Pure, so it is
 * checked without a screen.
 */
/** One line's strike: its start, the top of its 1 pt line and its length (pt), from the title box's top left. */
export type StrikeLine = { readonly x: number; readonly y: number; readonly width: number };

/**
 * Inter's metrics (units per em 2048): ascender 1984, descender 494, x-height 1118. The strike goes through the middle of the small letters, as a
 * pen line does, not through the line box's middle (which sits lower in the capitals' gap than the eye expects).
 */
const CONTENT = (1984 + 494) / 2048;
const X_MID = (1984 - 1118 / 2) / 2048;
/** The strike's thickness (pt). */
export const STRIKE = 1;

/**
 * The strike's top in a line box `lineHeight` tall set at `fontSize`: the glyphs' box is centred in the line (iOS and the web both put half of the
 * leading above it), and the strike sits on the middle of the x-height, minus half its thickness.
 */
export function strikeTop(lineTop: number, lineHeight: number, fontSize: number): number {
  return lineTop + (lineHeight - CONTENT * fontSize) / 2 + X_MID * fontSize - STRIKE / 2;
}

/** The same, from the glyphs' own box (the web's rects are that box, not the line's). */
export function strikeTopInGlyphs(glyphTop: number, fontSize: number): number {
  return glyphTop + X_MID * fontSize - STRIKE / 2;
}

/** Lines that hold nothing to strike (an empty line, a lone space) are left out. */
export function strikeable(line: StrikeLine): boolean {
  return line.width >= 1;
}

/** Two measures of the same lines, the same to the eye: a new measure that changes nothing draws nothing again. */
export function sameLines(a: readonly StrikeLine[] | null, b: readonly StrikeLine[] | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.length !== b.length) return false;
  return a.every((l, i) => Math.abs(l.x - b[i].x) < 0.5 && Math.abs(l.y - b[i].y) < 0.5 && Math.abs(l.width - b[i].width) < 0.5);
}
