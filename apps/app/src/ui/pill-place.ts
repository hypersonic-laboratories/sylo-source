/**
 * Where the chosen cell's pill starts in a segmented row whose chosen cell is as wide as its word: the track's padding, then the widths of the cells
 * before it. Undefined until the chosen cell and each before it has been measured.
 *
 * It is the widths that place the pill, never the chosen cell's own x: the web fires a layout only when a box's size changes, so a cell that was moved
 * by its neighbours narrowing (a scrollbar arriving after the first layout) kept its old x, and the pill stuck out past the track.
 */
export function pillLeft(ids: readonly string[], widths: Readonly<Record<string, number>>, index: number, inset: number): number | undefined {
  const chosen = ids[index];
  if (chosen === undefined || widths[chosen] === undefined) return undefined;
  let left = inset;
  for (const id of ids.slice(0, index)) {
    const width = widths[id];
    if (width === undefined) return undefined;
    left += width;
  }
  return left;
}
