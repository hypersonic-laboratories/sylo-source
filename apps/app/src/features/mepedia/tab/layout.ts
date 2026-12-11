/**
 * The tab's three layouts, by the width of the page it sits in (the frame's, never the window's: a docked panel or the sidebar takes its share):
 *
 *   phone    under 600     one column. The graph runs edge to edge under the title (about 250 tall, so the first screen holds the title, the graph, the period and its bars), the period, the sentence and the bars,
 *                          then the lists. The graph folds to a strip as the lists scroll (./fold).
 *   tablet   600 to 839    the same column, roomier: a taller graph, the period block centred at a readable width, the bars taller.
 *   wide     840 and up    two columns: the graph on the left, as tall as the window leaves it, standing still; on the right the period (the
 *                          pills, the sentence and the bars that play it) and the lists, which scroll. Nothing folds.
 *
 * 390 and 360 are phones; 820 is a tablet (the window less the sidebar leaves a 692 column); 1024, 1280 and 1440 are wide.
 */
export type Layout = "phone" | "tablet" | "wide";

export const TABLET_FROM = 600;
export const WIDE_FROM = 840;

export function layoutOf(width: number): Layout {
  if (width >= WIDE_FROM) return "wide";
  return width >= TABLET_FROM ? "tablet" : "phone";
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** The graph's height in the single column: about a third of a tall phone, a little more on a tablet. */
export function graphHeightOf(layout: Exclude<Layout, "wide">, windowH: number): number {
  return layout === "tablet" ? clamp(Math.round(windowH * 0.36), 340, 440) : clamp(Math.round(windowH * 0.3), 220, 300);
}

/** The two columns of the wide layout, from the frame's width: the instrument (graph and timeline) and the lists. */
export function columnsOf(width: number): { left: number; right: number; gap: number } {
  const gap = width >= 1040 ? 40 : 28;
  const right = clamp(Math.round((width - gap) * 0.45), 380, 500);
  return { left: width - gap - right, right, gap };
}

/** The wide layout's graph before it is measured: what a window leaves under the title row and the update line. */
export function wideGraphHeightOf(windowH: number): number {
  return clamp(windowH - 190, 360, 860);
}
