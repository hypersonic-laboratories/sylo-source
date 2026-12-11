/**
 * Where the list moves so a span of a row shows whole above the composer: the shared rule of `RevealRangeContext` (./reveal.ts). The span is the row's
 * top and bottom in the window. Its foot comes up to `clear` above the composer, but never so far that its top goes under the header; a span already
 * clear of the composer stays put. Up the list only, as the context says.
 */

export interface Room {
  /** The header's bottom edge, with the room kept under it. */
  readonly top: number;
  /** The composer's top edge, in the window. */
  readonly composerTop: number;
  /** Room kept between a span's foot and the composer. */
  readonly clear: number;
}

/** How many pt to scroll by (0 for none) to bring `span` clear of the composer. */
export function shiftToReveal(span: { readonly top: number; readonly bottom: number }, room: Room): number {
  const foot = room.composerTop - room.clear;
  let delta = span.bottom > foot ? span.bottom - foot : 0;
  if (span.top - delta < room.top) delta = Math.max(0, span.top - room.top);
  return delta < 1 ? 0 : delta;
}

/**
 * Whether a card's row grew since it was last laid out, by more than a fraction of a point (Android lays text out again at a slightly different
 * height). The first layout (`before` of 0) is the card arriving, which the list follows itself: it is no growth.
 */
export function grew(before: number, now: number, slop = 1): boolean {
  return before > 0 && now > before + slop;
}
