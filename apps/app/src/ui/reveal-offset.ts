/**
 * Where a scrolling sheet must move to keep the field being typed in in view (pure, so tests run without React Native; ./reveal-focused.ts applies it).
 */

/** The air kept between a field and the edge it is scrolled to (pt). */
const MARGIN = 16;

/**
 * Where to scroll a sheet's content so a field is in view: the new offset, or undefined when it already is. A field taller than most of the room (a long text
 * box) is left alone while any of it shows, so a tap in its middle never moves what is under the finger, and is shown from its top when none of it does.
 */
export function offsetToReveal(
  field: { readonly y: number; readonly height: number },
  scroll: { readonly top: number; readonly viewport: number },
): number | undefined {
  const { y, height } = field;
  const { top, viewport } = scroll;
  if (viewport <= 0) return undefined;
  const bottom = top + viewport;
  if (height > viewport * 0.6) {
    const shows = y + height > top && y < bottom;
    return shows ? undefined : Math.max(0, y - MARGIN);
  }
  if (y - MARGIN < top) return Math.max(0, y - MARGIN);
  if (y + height + MARGIN > bottom) return y + height + MARGIN - viewport;
  return undefined;
}
