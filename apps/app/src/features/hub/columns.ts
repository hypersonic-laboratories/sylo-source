/** How a wide shelf lays its rows side by side: by the room the page has, not by the window, since the sidebar can take a third of a wide window. */
export const WIDE_PAD = 44;
/** The least a row of a wide shelf needs: a picture, a name that reads, and a button. */
export const CELL_MIN = 270;
export const CELL_GAP = 28;
/** Rows side by side in `room` points: 3 where the page has its full width, fewer beside an open sidebar, 3 until it is measured (`room` 0). */
export const columnsIn = (room: number): number => (room <= 0 ? 3 : Math.max(1, Math.min(3, Math.floor((room + CELL_GAP) / (CELL_MIN + CELL_GAP)))));

/**
 * A wide shelf's grid that fills evenly (owner rule: no empty cell in a last row). It shows up to six, in at most `most` columns: a count that fits one row
 * fills that row; a longer one takes the widest columns it divides into (four in two rows of two). A count no width divides, past one row (five), shows one
 * fewer, since its head says "See all" past three; three in a room for two stand in one column, as nothing would show them otherwise.
 */
export function evenGrid(count: number, most: number): { columns: number; shown: number } {
  const n = Math.max(0, Math.min(count, 6));
  if (most <= 1 || n <= 1) return { columns: 1, shown: n };
  if (n <= most) return { columns: n, shown: n };
  for (let columns = most; columns >= 2; columns--) if (n % columns === 0) return { columns, shown: n };
  return n > 3 ? evenGrid(n - 1, most) : { columns: 1, shown: n };
}
