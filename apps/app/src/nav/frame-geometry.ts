/**
 * The page frame's arithmetic (nav/frame.ts draws it): computed from the window and the shell, never measured. Apart from the hook that reads
 * the window, so it's tested without the app.
 */
import { layout } from "../design/tokens";

export const FRAME = {
  /** The frame's widest: Today's two columns (2 × 520 + 56). */
  maxWidth: 1096,
  /** A page's column beside the sidebar (layout.page), centred in the frame. */
  column: layout.page,
  /** The page's side padding beside the sidebar (32 at studio widths). */
  gutter: layout.gutter.studio,
  /** The web's scrollbar (public/index.html, scrollbar.guard.test.ts): a tab's page keeps its room at both edges, so a page that scrolls stands where one that fits does. */
  scrollbar: 9,
  /** Where the title row starts, from the page's top (the web has no status bar above it). */
  titleTop: 24,
  /** The title row's height: the face (TAB_AVATAR, 56) beside title.large's line. */
  titleRow: 56,
  /** Today's two columns each keep at least this (an iPhone mini's column, 343)… */
  minColumn: 340,
  /** …with this between them (even columns)… */
  gap: 56,
  /** …or this, in a frame narrower than `roomy`. */
  gapTight: 40,
  roomy: 960,
  /** The window width from which the page column is `layout.page` (a desktop window, an iPad held wide); below it a page keeps the old 640. */
  wideAt: 1024,
  /** The least the globe's header keeps before it gives up the page's axis for the stage's (the field and the segments need this much). */
  minHeader: 440,
} as const;

export type FrameGeometry = {
  /** The web beside the sidebar: the one shared frame applies. */
  shared: boolean;
  /** The scroll content's side padding (16 on a phone, 32 beside the sidebar). */
  gutter: number;
  /** The frame's width at this window, for arithmetic (its view follows the page in CSS). */
  width: number;
  /** The page column's widest at this window: `layout.page` from FRAME.wideAt, else the old `layout.prose`. */
  columnMax: number;
  /** The page column's width at this window (the frame's, under two columns). */
  columnWidth: number;
  /** Two columns fit (Today). */
  twoColumns: boolean;
  /** Between the two columns. */
  gap: number;
};

/**
 * The frame at a window `windowW` wide whose page (the window less the sidebar and a panel beside it) is `main` wide. Beside the sidebar
 * (`sidebar`) the page column is `layout.page` wide from a window of FRAME.wideAt, centred in the frame; anywhere else, and in a narrower window, it is
 * the old centred `layout.prose`.
 */
export function frameGeometry({ windowW, main, sidebar, split }: { windowW: number; main: number; sidebar: boolean; split: boolean }): FrameGeometry {
  if (!sidebar) {
    // not the desktop shell (a phone, a foldable's inner screen, a tablet, the phone-width web): the page is the window, one gutter in from each edge, and
    // nothing caps it, which is what lines the header's buttons up with the content on a wide screen.
    const two = split && windowW >= layout.breakpoints.large;
    const w = Math.max(0, windowW - 2 * layout.gutter.compact);
    return { shared: false, gutter: layout.gutter.compact, width: w, columnMax: Number.POSITIVE_INFINITY, columnWidth: w, twoColumns: two, gap: FRAME.gap };
  }
  const w = Math.max(0, Math.min(FRAME.maxWidth, main - 2 * FRAME.gutter));
  const gap = w >= FRAME.roomy ? FRAME.gap : FRAME.gapTight;
  const two = split && w >= 2 * FRAME.minColumn + gap;
  const columnMax = windowW >= FRAME.wideAt ? FRAME.column : layout.prose;
  return { shared: true, gutter: FRAME.gutter, width: w, columnMax, columnWidth: two ? w : Math.min(w, columnMax), twoColumns: two, gap };
}

/**
 * Where a page's column starts, from the leading edge of the stage it is centred in: the page less any panel docked beside it (the globe's, the
 * library's pane). The stage is centred on its own axis, so the title lands where the other tabs' does and the column keeps its gutter at the
 * least. `column` is the column's width (the page's, FRAME.column, unless a layout asks for more).
 */
export function columnStart(stageW: number, column: number = FRAME.column): number {
  return FRAME.gutter + Math.max(0, (stageW - FRAME.gutter * 2 - column) / 2);
}

/**
 * The globe's header column, from the leading edge of a page `areaW` wide whose panel takes `panelW` of its trailing edge. It sits on the page's own
 * axis, so the title does not move when you switch between the globe and the other segments (which have no panel), narrowed to clear the panel; where
 * that would leave less than FRAME.minHeader it is centred in the stage the panel leaves instead.
 */
export function stageColumn(areaW: number, panelW: number): { start: number; width: number } {
  const stageW = areaW - panelW;
  const column = Math.min(FRAME.column, Math.max(0, areaW - FRAME.gutter * 2));
  const half = Math.min(column / 2, stageW - FRAME.gutter - areaW / 2);
  if (half * 2 >= FRAME.minHeader) return { start: areaW / 2 - half, width: half * 2 };
  const width = Math.min(column, Math.max(0, stageW - FRAME.gutter * 2));
  return { start: FRAME.gutter + (stageW - FRAME.gutter * 2 - width) / 2, width };
}
