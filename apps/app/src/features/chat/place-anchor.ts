/**
 * What the list holds in place (Legend List's maintainVisibleContentPosition) for the reader: while away from the end, a row above that is measured after it was
 * drawn at its guess (the kinds the chat draws differ in height: pictures, tables, code) must not move what is read, so size anchoring is on whenever the reader is
 * away, and the rows of a page landing above are held too (`data`) while it lands. While pinned only the end follower moves the list, and the page landing is the only
 * thing held. One value per state, so it is the same object between renders.
 */
const HOLD_SIZE = { size: true } as const;
const HOLD_BOTH = { data: true, size: true } as const;
export function placeAnchor({
  away,
  keepPlace,
}: {
  away: boolean;
  keepPlace: boolean | undefined;
}): { readonly data?: boolean; readonly size?: boolean } | undefined {
  if (away) return keepPlace ? HOLD_BOTH : HOLD_SIZE;
  return keepPlace ? HOLD_BOTH : undefined;
}
