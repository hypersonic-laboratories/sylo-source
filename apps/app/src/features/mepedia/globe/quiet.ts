/**
 * The quiet globe: Mepedia's globe while your world is still small (no page but yours, or only a few). A constellation of one star
 * reads as nothing at all, so a sparse globe draws the sphere it hangs on: the onboarding globe's meridians (./birth `LINES`) at a
 * whisper, turning slowly round you on the ambient clock, while you stay at the front. As pages come the sphere fades, and from
 * `QUIET_PAGES` pages beside yours the globe is the constellation alone, as it always was.
 *
 *   quietAlpha(model.pages.length - 1)   // the sphere's opacity for a world of that many pages beside yours (the model, once)
 *   quietTurn(t)                         // how far it has turned at the ambient clock t (s): 0 holds it still
 *
 * Reduce Motion, a screen out of sight and the app in the background hold the ambient clock at 0 (design `useAmbientMotion`), so the
 * sphere is still then: the same picture, nothing travelling.
 *
 * Pure numbers and worklets: the native canvas reads them on the UI thread, the web on its own frames (./scene).
 */

/** The sphere's opacity over a globe of you alone: a little above the born globe's resting whisper (./birth `WIRE_REST`), since it is all there is. */
export const QUIET_ALPHA = 0.2;
/** From this many pages beside yours the sphere is gone: a constellation of that many carries the globe on its own. */
export const QUIET_PAGES = 8;
/** One turn of the sphere every QUIET_PERIOD s: a meridian passes every ten seconds, slow enough to read as stillness that breathes. */
export const QUIET_PERIOD = 120;

/** The sphere's opacity for a world of `others` pages beside yours: QUIET_ALPHA alone, falling evenly to none at QUIET_PAGES. */
export function quietAlpha(others: number): number {
  "worklet";
  if (!Number.isFinite(others) || others <= 0) return QUIET_ALPHA;
  return QUIET_ALPHA * Math.max(0, 1 - others / QUIET_PAGES);
}

/** How far the sphere has turned about its poles (rad) at the ambient clock `t` (s): 0 at 0, a whole turn every QUIET_PERIOD s. */
export function quietTurn(t: number): number {
  "worklet";
  if (!Number.isFinite(t) || t <= 0) return 0;
  return ((t % QUIET_PERIOD) / QUIET_PERIOD) * Math.PI * 2;
}
