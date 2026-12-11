// Where a side chat's menu opens when its sidebar row is held: the row lifts in place, and the menu's card hangs below it, or
// above it when the screen has no room below. Apart from ThreadMenu so the arithmetic is tested without a screen.

/** Where a held row sits on screen (window points), for the menu to lift it in place. */
export type RowFrame = { x: number; y: number; width: number; height: number };

/** Each item's height, and the card's padding above and below them: the card's height before it's laid out. Compact, as a system menu. */
export const ITEM_H = 44;
export const CARD_PAD = 6;
export const CARD_W = 240;
/** Between the lifted row and the card. */
export const GAP = 8;
/** The card never comes closer than this to the screen's edges. */
const EDGE = 12;

/** An item's height at the person's text size, as a message's menu has it: its word's line grown up to MenuRow's 2× cap, 9 above and below. */
export function itemHeight(fontScale: number, line: number): number {
  return Math.max(ITEM_H, Math.ceil(line * Math.min(fontScale, 2)) + 18);
}

/** The card's top-left for a held row with `items` items `itemH` tall: below it, or above it when the screen has no room below. */
export function cardPlace(row: RowFrame, items: number, screen: { width: number; height: number }, insets: { top: number; bottom: number }, itemH = ITEM_H) {
  const h = items * itemH + CARD_PAD * 2;
  const below = row.y + row.height + GAP;
  const top = below + h <= screen.height - insets.bottom - EDGE ? below : Math.max(insets.top + EDGE, row.y - GAP - h);
  const left = Math.min(Math.max(EDGE, row.x), screen.width - CARD_W - EDGE);
  return { top, left, above: top < row.y };
}

/** A hairline between a menu's groups, with the air above and below it. */
export const DIVIDER_H = 13;
/** A menu opened beside a button (the rail's): wider than a held row's, for its rows' keys at their ends. */
export const BESIDE_W = 272;

/**
 * The card's top-left beside a button at the window's edge (the rail's menu at its foot): past the button's far side, its bottom on the
 * button's bottom, so it rises from where it was opened, kept inside the window. `h` is the card's height; `rtl` puts it on the other side.
 */
export function besidePlace(
  button: RowFrame,
  h: number,
  screen: { width: number; height: number },
  insets: { top: number; bottom: number },
  rtl = false,
  w = BESIDE_W,
) {
  const x = rtl ? button.x - GAP - w : button.x + button.width + GAP;
  const left = Math.min(Math.max(EDGE, x), screen.width - w - EDGE);
  const top = Math.max(insets.top + EDGE, Math.min(button.y + button.height - h, screen.height - insets.bottom - EDGE - h));
  return { top, left };
}
