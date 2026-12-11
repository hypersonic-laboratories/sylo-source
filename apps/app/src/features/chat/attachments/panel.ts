/**
 * The attach panel's geometry as plain functions the sheet only draws: where the wide window's panel sits and how wide it is (it follows the
 * composer, up to a widest), and how its three choices lie so each shows its whole word at any window width and text size.
 */

import { layout } from "../../../design/tokens";

/** A span of the window, left edge and width. */
export type Span = { x: number; width: number };

/** Where the "+" is in the window, and the composer it belongs to. A wide window opens the panel over the composer's width. */
export type Anchor = { x: number; y: number; width: number; height: number; column?: Span };

/** The panel's narrowest (a composer narrower than this still gets the room for its choices) and widest. */
export const PANEL_MIN = 340;
export const PANEL_MAX = layout.chatColumn;
/** The panel's clearance from the window's edge. */
export const PANEL_EDGE = 12;

/**
 * The wide panel in a window `windowW` wide: as wide as the composer it opens from, between `PANEL_MIN` and `PANEL_MAX` and always inside the
 * window, with its left edge on the composer's. With no composer measured it is `PANEL_MIN` at the "+", else centred.
 */
export function panelFrame(windowW: number, anchor: Anchor | undefined): { left: number; width: number } {
  const room = Math.max(0, windowW - 2 * PANEL_EDGE);
  const wanted = anchor?.column ? Math.min(PANEL_MAX, Math.max(PANEL_MIN, anchor.column.width)) : PANEL_MIN;
  const width = Math.min(room, wanted);
  const from = anchor?.column?.x ?? anchor?.x ?? (windowW - width) / 2;
  return { width, left: Math.min(Math.max(PANEL_EDGE, from), Math.max(PANEL_EDGE, windowW - width - PANEL_EDGE)) };
}

/** The choices side by side with the icon beside the word (`inline`), the icon over the word (`stacked`), or a list of rows (`list`). */
export type ChoiceFit = "inline" | "stacked" | "list";

/** What a button spends besides its word: the row's two paddings, the gap between buttons, a button's own padding, the icon and its gap. */
const ROW_PAD = 32;
const BUTTON_GAP = 8;
const BUTTON_PAD = 16;
const ICON = 20;
const ICON_GAP = 8;
/** The subheadline's size and the longest word's width in ems ("Camera" measures 2.9 on a phone; allowed 3.3), so the word is allowed for before it is drawn. */
export const WORD_SIZE = 15;
export const WORD_EMS = 3.3;

/**
 * How `count` choices lie in a panel `panelW` wide at text scale `fontScale`: beside their icons while each word fits there, stacked under them
 * while it fits alone, else the list, whose rows are the panel's whole width. A word is never cut: it moves to the next layout first.
 */
export function choiceFit(panelW: number, count: number, fontScale: number): ChoiceFit {
  const each = (panelW - ROW_PAD - BUTTON_GAP * Math.max(0, count - 1)) / Math.max(1, count) - BUTTON_PAD;
  const word = WORD_SIZE * Math.max(1, fontScale) * WORD_EMS;
  if (each >= ICON + ICON_GAP + word) return "inline";
  return each >= word ? "stacked" : "list";
}
