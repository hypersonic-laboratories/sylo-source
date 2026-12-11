/**
 * The Drive on the desktop shell, as arithmetic (computed from the window and the shell, never measured). The browser stands in the page's own
 * column (nav/frame.ts), where every tab's title and rows stand, so nothing moves when you switch tabs. The details of what is picked dock at the
 * page's trailing edge while something is picked (and the storage's breakdown, while it is open); with nothing picked the pane is away and the
 * column is the page's. Widths are Mepedia's side panel's own.
 */

/** The pane's width: wide pages, and the narrowest that still shows the browser. */
export const PANE_W = 380;
export const PANE_W_NARROW = 340;

/** How much room the pane takes in a page `main` wide while it is open. */
export function paneWidth(main: number): number {
  return main >= 1240 ? PANE_W : PANE_W_NARROW;
}

/** The grid's columns at their most (the phone-width Drive's four, so the two layouts read as one), the smallest tile, and the gap between tiles. */
const COLS = 4;
const TILE_MIN = 112;
const TILE_GAP = 16;
/**
 * The room a tile keeps around its face, which its selection fills. The grid stands this far out past the column at each side (`outset`), so the
 * faces, not that empty room, are what line up with the search field and the title above them; a picked tile's tint reaches past the column, as a
 * selection does in a file browser.
 */
export const TILE_PAD = 4;

export type BrowserGeometry = {
  /** The pane's width while it is open. */
  paneW: number;
  /** The browser's column now: the page's column, or what the open pane leaves of it. */
  column: number;
  cols: number;
  tile: number;
  gap: number;
  /** How far the grid stands out past the column at each side. */
  outset: number;
};

/**
 * The browser in a page `main` wide whose column goes no wider than `columnMax`, `gutter` in from each edge, with `scroll` kept for the page's
 * scrollbar. Beside the open pane the column keeps `clear` at each edge where that is more than the gutter (the website's ▯ stands at the page's
 * leading edge, and the title must not run under it). The number of columns is what fits beside the open pane, whether or not it is open: opening it makes the tiles a little smaller and
 * never wraps them into other rows, so what you clicked stays in its row and its column.
 */
export function browserGeometry({
  main,
  columnMax,
  gutter,
  scroll,
  pane,
  clear = 0,
}: {
  main: number;
  columnMax: number;
  gutter: number;
  scroll: number;
  pane: boolean;
  clear?: number;
}): BrowserGeometry {
  const paneW = paneWidth(main);
  const columnBeside = (taken: number, edge: number) => Math.max(0, Math.min(columnMax, main - taken - scroll - edge * 2));
  const beside = columnBeside(paneW, Math.max(gutter, clear));
  const cols = Math.max(2, Math.min(COLS, Math.floor((beside + TILE_GAP) / (TILE_MIN + TILE_GAP))));
  const column = pane ? beside : columnBeside(0, gutter);
  return { paneW, column, cols, tile: Math.floor((column + TILE_PAD * 2 - TILE_GAP * (cols - 1)) / cols), gap: TILE_GAP, outset: TILE_PAD };
}

/** What an open details pane is about: what is selected, else this folder, else the storage's breakdown (the header's (i) and the pane following a pick). */
export type PaneAbout = { kind: "ids"; ids: readonly string[] } | { kind: "storage" };

export function paneAbout(selected: readonly string[], folderId: string | undefined): PaneAbout {
  if (selected.length > 0) return { kind: "ids", ids: selected };
  return folderId ? { kind: "ids", ids: [folderId] } : { kind: "storage" };
}
