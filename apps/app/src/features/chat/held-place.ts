// Where a held message's bubble, its bar of reactions and its menu go (./MessageMenu.tsx). Like the system's context menus, the three stay
// together: a bubble too low for the menu under it moves up, and one too tall for the room between them shows its top. Apart from the menu
// so the arithmetic is tested without a screen.

/** A held bubble's place on screen, in window points. */
export type HeldFrame = { x: number; y: number; width: number; height: number };

export const EDGE = 12;
/** Between the bar, the bubble and the menu. */
export const GAP = 8;
export const BAR_H = 52;
/** Each of the menu's items, and its padding above and below them: compact, as a system menu. */
export const ITEM_H = 40;
export const CARD_PAD = 6;
/** The line under the menu's items that says when the message was said (when the thread knows). */
export const TIME_H = 30;
export const CARD_W = 236;
/** Each reaction in the bar, and the bar's padding at its ends. */
export const CHOICE = 40;
export const BAR_PAD = 6;
/** The least of a bubble shown when it's taller than the room between its bar and its menu. */
const MIN_SHOWN = 48;

/** The bubble's top and how much of it shows, and the bar's and the menu's tops: the bubble moved only as far as the three need to fit. */
export function heldPlace(
  frame: HeldFrame,
  options: { readonly withBar: boolean; readonly items: number; readonly itemH?: number; readonly extra?: number },
  screen: { readonly height: number },
  insets: { readonly top: number; readonly bottom: number },
) {
  const above = options.withBar ? BAR_H + GAP : 0;
  const cardH = options.items * (options.itemH ?? ITEM_H) + CARD_PAD * 2 + (options.extra ?? 0);
  const ceiling = insets.top + EDGE + above;
  const floor = screen.height - insets.bottom - EDGE - cardH - GAP;
  const shown = Math.max(MIN_SHOWN, Math.min(frame.height, floor - ceiling));
  const top = Math.max(ceiling, Math.min(frame.y, floor - shown));
  return { top, shown, barTop: top - above, cardTop: top + shown + GAP };
}

/** How many quick reactions fit in the bar at this width, with the + after them and EDGE either side, and the bar's width. */
export function barFit(windowWidth: number, quick: number) {
  const slots = Math.floor((windowWidth - 2 * EDGE - 2 * BAR_PAD) / CHOICE);
  const shown = Math.max(1, Math.min(quick, slots - 1));
  return { shown, width: (shown + 1) * CHOICE + 2 * BAR_PAD };
}
