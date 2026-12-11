/**
 * How Connectors' Featured cards lie, as plain style objects (no React Native, so the render guard draws these very objects in a browser:
 * ./featured.render.test.ts). One rule: no card is ever cut. A page wide enough lays the three side by side, equal; any other width, or large text,
 * stacks them one to a line, each as wide as the column and as tall as its words need. There is no strip that scrolls sideways with the next card
 * peeking at the edge: that drew Slack's card as "Slac…" at 390.
 */

/** Under this width (pt) of the page's column, or at large text, the cards stack instead of sharing the row. */
export const SIDE_BY_SIDE_FROM = 440;
export const FEATURED_GAP = 12;
/** The logo's plate, pt. */
export const FEATURED_PLATE = 44;

/** Whether the cards share one row at this column width and text size. */
export function lieAcross(width: number, large: boolean): boolean {
  return width >= SIDE_BY_SIDE_FROM && !large;
}

export const featuredLayout = {
  /** The three cards in one row, equal. */
  together: { flexDirection: "row", gap: FEATURED_GAP, alignItems: "stretch" },
  /** The cards one under another, each the column's width. */
  stacked: { flexDirection: "column", gap: FEATURED_GAP },
  /** A card's hit area in the row: an equal share, which may shrink below its words' width so they wrap. */
  equal: { flex: 1, minWidth: 0 },
  card: { padding: 14, gap: 12 },
  /** A card in the row: logo over words. */
  cardAcross: { flex: 1, minHeight: 144 },
  /** A card on its own line: logo beside words. */
  cardLine: { flexDirection: "row", alignItems: "center", gap: 14 },
  /** The words: they wrap in the room the logo leaves, and never push the card wider. */
  words: { gap: 2, flexShrink: 1, minWidth: 0 },
} as const;
