import { useFontScale } from "./useFontScale";

/**
 * How far down a glyph sits to centre on the first line of a text that scales with Dynamic Type
 * (`line` pt at 1×, the type token's line height): 1 pt for a 16 disc on an 18 pt footnote line, about
 * 21 at the largest size, where a fixed offset left the glyph riding the line's top edge.
 */
export function useFirstLine(line: number, glyph: number): number {
  const fontScale = useFontScale();
  return Math.max(0, (line * fontScale - glyph) / 2);
}
