/**
 * The composer's fade: how the transcript leaves at the capsule. On the web and the desktop apps the messages stay sharp and thin out
 * into the page through one long, soft gradient that ends AT the capsule's top edge, with no solid strip between the two. On a phone they are whole
 * right down to the capsule and leave behind it (`composerUnder`, `phoneFade`, below). Transcript.tsx (a phone) and
 * Transcript.web.tsx (the web and the desktop apps) draw it with ui/EdgeFade, the header's own recipe turned over (`edge="bottom"`: the page's colour
 * whole at the foot, eased out to nothing `COMPOSER_FADE` points up, through the measured stops of ui/edgeFadeCurve.ts). No blur, no tint.
 *
 * It is drawn only while content is under it: the list's rest room (`COMPOSER_CLEAR`) is one message gap, and `composerFadeOpacity` brings the ramp in as
 * the end of the list scrolls away from the bottom, so at rest nothing is thinned and the gap to the capsule is the same every time.
 */

/** The ramp's length, in points, from the page's colour at the capsule's top to clear. Longer than the header-less 12 it replaced, shorter than a bubble. The web's and the desktop apps'. */
export const COMPOSER_FADE = 36;

/**
 * A phone (the 36 pt ramp above the capsule once faded too early): a message is read as it is right
 * down to the capsule, and leaves behind it.
 * - `composerUnder`: how far the transcript runs on under the capsule's top edge: a one-line capsule's height and, given it, the composer's own padding below
 *   the capsule (the bottom bar's inset), so the list reaches the window's foot. The iPhone's capsule and its bar are glass, so what goes behind them is
 *   blurred by the glass itself (where the glass is solid, an older iOS or Reduce Transparency, it is simply covered); Android's capsule is not glass, and
 *   the list stops at its top as before.
 * - `PHONE_FOOT`: the iPhone's ramp, at the list's end. A message is at full strength behind the capsule and the bar, so the glass has something to blur
 *   (the owner, the same day, of two other chat apps: "the content bleeds behind it"; and he asked for the same behind the bar). Nothing is thinned above the capsule:
 *   the glass is the fade.
 * - `PHONE_LEAD`: Android's ramp, above the capsule's top: short, so a message is read almost to the capsule.
 * - `phoneFade`: the ramp's length, measured up from the list's end.
 */
export const PHONE_UNDER_IOS = 44;
export const PHONE_FOOT = 16;
export const PHONE_LEAD = 10;

/** `below`: the composer's own padding under the capsule (the bottom bar's inset), so the list reaches the window's foot and a message passes behind the bar's glass too. */
export function composerUnder(os: string, below = 0): number {
  return os === "ios" ? PHONE_UNDER_IOS + below : 0;
}

export function phoneFade(os: string): number {
  return os === "ios" ? PHONE_FOOT : PHONE_LEAD;
}

/** The air under the last message at rest, measured to the capsule's top: one gap between messages, ROW_GAP.break (./row-gap.ts; composer-fade.test.ts holds them equal: the same small gap every time). */
export const COMPOSER_CLEAR = 16;

/**
 * How much of the fade is drawn for a list whose end is `gap` pt below what shows: none at rest (the last message sits above the capsule, nothing is under it),
 * whole once the content has reached the capsule's edge. It follows the scroll, so the gradient shows only while there is content to thin out.
 */
export function composerFadeOpacity(gap: number): number {
  return Math.min(1, Math.max(0, gap / COMPOSER_CLEAR));
}

/** The bare page between the transcript's foot and the capsule: none. The fade ends on the capsule, so nothing solid shows above it. */
export const COMPOSER_TOP_PAD = 0;
