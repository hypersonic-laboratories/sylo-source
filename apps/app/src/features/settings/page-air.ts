/**
 * The one vertical rhythm of a Settings page (./parts `SettingsPage`), on every sheet and pane that draws one.
 *
 * Every block at the page's top level brings the air ABOVE itself: a card of rows (`Group`), the page's first words, a hero, a form. The header's row
 * leaves only a sliver (./SettingsHeader `PAGE_AIR`), so whatever a page opens with stands the same distance under its title. A block without its own air
 * sat 4 pt under the Back button, which is how a page that opened with words looked squeezed while one that opened with a card did not.
 */

/** The air above a block: between the header and the page's first one, and between any two. */
export const BLOCK_AIR = 24;

/** Above a control that belongs to the header (a search field, tabs): nearer the title than the page's content, never against it. */
export const CONTROL_AIR = 12;

/** The page's first words, at the page's own edge. */
export const LEDE = { marginTop: BLOCK_AIR } as const;

/** Small print standing alone, before the cards or after them, on the cards' 16 pt inset. */
export const NOTE = { marginTop: BLOCK_AIR, marginHorizontal: 16 } as const;

/** The least air above a page that is only a message (./PageNote), and its share of the window's height. */
const MESSAGE_AIR = 48;
const MESSAGE_SHARE = 0.12;

/** How far down a page that is only a message starts: a share of the window, so it sits in the page and not against its header. */
export function messageTop(windowHeight: number): number {
  return Math.max(MESSAGE_AIR, Math.round(windowHeight * MESSAGE_SHARE));
}
