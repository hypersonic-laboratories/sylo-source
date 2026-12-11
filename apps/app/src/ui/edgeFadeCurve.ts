/**
 * The header fade: how a message scrolled up under a floating header leaves. The messages stay sharp (no backdrop blur, no
 * tint, no band) and fade to the page's own colour through one long smooth gradient, so the words near the top are nearly gone and the header's
 * avatar, name pill and buttons float on the page itself. EdgeFade.tsx draws the stops this file returns, the same on iOS, Android, the web and the
 * desktop apps (they render the web build). Pure, so a test reads exactly what is drawn.
 * (One place adds a blur under this fade and thins it: an iPhone's header. See `BLUR_STEPS` at the foot of this file.)
 *
 * Measured from a screenshot of a chat (1000 px wide, the avatar at the top): the share of a line's ink that still shows, read from the peak
 * luminance of each line of text against the page and the bubble behind it. `t` is the depth down the fade (0 the window's top, 1 where the
 * fade ends, 24 px under the name pill's foot); `shows` how much of the message shows through:
 *
 *   t      0.03  0.21  0.41  0.68  0.86  1.00
 *   shows  0.08  0.26  0.46  0.78  0.93  1.00
 *
 * That is a straight line from the top to nearly the foot with a soft landing. FADE_CURVE is that line, rounded, with the foot eased to nothing and
 * every point a little more faded than measured (never less), so text behind the avatar, the pill and the buttons competes with them no more than
 * it does in the screenshot. The colour is the page's background and nothing else, so the top is never darker than the page: the veil is the page showing
 * through, whole at the window's top (alpha 1 is the page's own colour, so it is no band) and easing away from there.
 */
import { withAlpha } from "../design/color";

/** One stop of the fade: `at` the depth (0 top, 1 foot), `alpha` how much of the page's colour covers the message there. */
export type FadeStop = { at: number; alpha: number };

/**
 * The curve, written down: the page's colour over the message, by depth. Falls every step, never a plateau (a plateau reads as a band), and lands on
 * the page exactly: alpha 0 at the foot, where the first resting message is sharp.
 */
export const FADE_CURVE: readonly FadeStop[] = [
  { at: 0, alpha: 1 },
  { at: 0.1, alpha: 0.9 },
  { at: 0.2, alpha: 0.79 },
  { at: 0.3, alpha: 0.68 },
  { at: 0.4, alpha: 0.57 },
  { at: 0.5, alpha: 0.46 },
  { at: 0.6, alpha: 0.35 },
  { at: 0.7, alpha: 0.235 },
  { at: 0.8, alpha: 0.12 },
  { at: 0.9, alpha: 0.038 },
  { at: 0.95, alpha: 0.013 },
  { at: 1, alpha: 0 },
];

/** The most the fade may change over 1% of its height (its smoothness bound: no step, no edge). The curve's steepest part is 0.0115. */
export const MAX_STEP_PER_PERCENT = 0.015;

/** How many stops are drawn: the table, sampled finely, so a gradient's own straight lines between them cannot show as creases. */
export const SAMPLES = 25;

/**
 * The alpha at depth `t` (0 to 1): the table joined by a monotone cubic (Fritsch and Carlson), so the curve is smooth where two straight segments of
 * the table meet, and never overshoots (it cannot rise between two falling stops).
 */
export function alphaAt(t: number, stops: readonly FadeStop[] = FADE_CURVE): number {
  const x = Math.min(1, Math.max(0, t));
  const n = stops.length;
  const slope = (i: number) => (stops[i + 1].alpha - stops[i].alpha) / (stops[i + 1].at - stops[i].at);
  const d = Array.from({ length: n }, (_, i) => {
    if (i === 0) return slope(0);
    if (i === n - 1) return slope(n - 2);
    const a = slope(i - 1);
    const b = slope(i);
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  // the last stop eases in: the fade lands on the page with no slope, so the foot is no edge
  d[n - 1] = 0;
  let i = 0;
  while (i < n - 2 && x > stops[i + 1].at) i++;
  const h = stops[i + 1].at - stops[i].at;
  const s = (x - stops[i].at) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  const v = (2 * s3 - 3 * s2 + 1) * stops[i].alpha + (s3 - 2 * s2 + s) * h * d[i] + (-2 * s3 + 3 * s2) * stops[i + 1].alpha + (s3 - s2) * h * d[i + 1];
  return Math.min(1, Math.max(0, v));
}

/** The stops EdgeFade draws, top first: `SAMPLES` of the curve, 0 to 1 by even steps, ending on alpha 0 exactly. */
export function fadeStops(samples: number = SAMPLES): FadeStop[] {
  return Array.from({ length: samples }, (_, i) => {
    const at = i / (samples - 1);
    return { at, alpha: i === samples - 1 ? 0 : Math.round(alphaAt(at) * 1000) / 1000 };
  });
}

/** Where, as a share of the ramp's first sample step, the extra samples go that make the join with the hold fine (see `fadeStopsBelowStrip`). */
const JOIN_STEPS = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875] as const;

/** The most of a fade's height the held status strip may take: a short fade (a tab's, or the chat's before its header is measured) keeps most of its length for the ramp. */
export const MAX_HOLD_SHARE = 0.6;

/**
 * The stops for a window with a status bar: the same curve, but it starts where the status bar ends. A phone chat holds the page's colour over the
 * message through the whole strip the clock and the indicators sit in (measured: `PHONE_STRIP_SHOWS`; here the strip is the page's colour whole, so nothing of a line shows, not even a ghost) and only then
 * begins to ease, so no word reads under the clock. `strip` is the status bar's height (the safe-area top, points) and `height` the whole fade's.
 *
 * The strip is a leading stop of the table the curve is sampled from (`(0, top), (share, top)`, then the table squeezed into what is left), so the cubic
 * through it has no slope where the strip meets the ramp (the strip is flat, the ramp falls: a monotone cubic gives that join a zero derivative) and the
 * hold is no crease, however many points tall it is. The hold is at most the strip and at most `MAX_HOLD_SHARE` of the fade. A window with no status bar
 * (strip 0) gets `fadeStops()` unchanged.
 */
export function fadeStopsBelowStrip(strip: number, height: number, samples: number = SAMPLES): FadeStop[] {
  const share = height > 0 ? Math.min(MAX_HOLD_SHARE, Math.max(0, strip / height)) : 0;
  if (share <= 0) return fadeStops(samples);
  const top = FADE_CURVE[0].alpha;
  const table: FadeStop[] = [{ at: 0, alpha: top }, ...FADE_CURVE.map((s) => ({ at: share + s.at * (1 - share), alpha: s.alpha }))];
  // sampled evenly along the ramp, and eight times as finely over its first step: the straight line from the hold's end to the first sample is the one
  // place a slope starts from nothing, and the shorter it is, the smaller the change of slope the eye could catch there (and to four places, so a short
  // step is not rounded into a staircase)
  const along = [0, ...JOIN_STEPS.map((f) => f / (samples - 1)), ...Array.from({ length: samples - 1 }, (_, i) => (i + 1) / (samples - 1))];
  const ramp = along.map((u) => {
    const at = share + (1 - share) * u;
    return { at, alpha: u === 1 ? 0 : Math.round(alphaAt(at, table) * 10000) / 10000 };
  });
  return [{ at: 0, alpha: top }, ...ramp];
}

/**
 * THE stops a fade draws, for the edge it is on, the status bar's height `strip` and its own `height`: what EdgeFade hands to the gradient on every platform,
 * and what the guards read (top-edge.test.ts, edgeFade.test.ts, the browser luminance profile), so a test measures what a phone draws and not a curve no phone does.
 * Only a top edge can sit under a status bar; the bottom edge is the curve.
 */
export function drawnStops(edge: "top" | "bottom", strip: number, height: number): FadeStop[] {
  return edge === "top" ? fadeStopsBelowStrip(strip, height) : fadeStops();
}

/** The fade's alpha `y` points down a fade `height` points tall (linear between the drawn stops, as every gradient is), 0 below it. */
export function alphaAtPoints(y: number, height: number, stops: readonly FadeStop[] = fadeStops()): number {
  if (height <= 0 || y >= height) return 0;
  const at = Math.max(0, y) / height;
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1];
    const b = stops[i];
    if (at <= b.at) return a.alpha + ((b.alpha - a.alpha) * (at - a.at)) / (b.at - a.at || 1);
  }
  return 0;
}

/** The gradient as drawn, top (or, for the bottom edge, the strong end) first: the page's colour `canvas` (a hex) at each stop's alpha. Every platform draws this list. */
export function fadeGradient(canvas: string, edge: "top" | "bottom" = "top", stops: readonly FadeStop[] = fadeStops()): { at: number; color: string }[] {
  const along = edge === "top" ? stops : [...stops].reverse().map((s) => ({ at: 1 - s.at, alpha: s.alpha }));
  return along.map((s) => ({ at: s.at, color: withAlpha(canvas, s.alpha) }));
}

/** The same as a CSS `linear-gradient` (always downward: the bottom edge's list already runs clear to strong), what the web draws and what the browser test renders. */
export function fadeCss(canvas: string, edge: "top" | "bottom" = "top", stops: readonly FadeStop[] = fadeStops()): string {
  return `linear-gradient(to bottom, ${fadeGradient(canvas, edge, stops)
    .map((g) => `${g.color} ${(g.at * 100).toFixed(2)}%`)
    .join(", ")})`;
}

/** The air kept between a header's foot and the first line that rests below it, at least: the fade ends here, so a line at rest never sits under it. */
export const REST_CLEAR = 12;

/** The thinnest the fade gets, on a window without a status bar: under the web header's 14 pt top padding. */
export const EDGE_MIN = 12;

/** The fade before a header has been measured: the status bar's strip alone, never thinner than EDGE_MIN. */
export function stripHeight(safeTop: number): number {
  return Math.max(EDGE_MIN, Math.floor(safeTop));
}

/**
 * A window with a status bar (a phone): how far below the bar's strip the fade runs. Messages fading under the whole header
 * faded too early. So on a phone the fade belongs to the status bar: the page's colour whole over the clock, eased
 * away by a short way under the strip, and a message under the avatar, the name and the buttons is read as it is until it gets there.
 * 30 at first, but the header still faded too low. A header button's top is some 25 pt under the strip, so a fade that long was still
 * thinning what passed behind the buttons. 8: the fade is over before anything of the header begins.
 */
export const BELOW_STRIP = 8;

/**
 * How much of the status bar's strip, from the window's top, keeps the page's colour whole (`heldStrip`): the clock and the indicators sit in it. The
 * ramp starts in the strip's foot, which is empty, so a line is already half back by the strip's end.
 */
export const STRIP_HOLD = 0.65;

/** Whether the window has a status bar to fade under: a safe-area top taller than the thinnest fade (the web and a phone on its side have none). */
export function hasStatusBar(safeTop: number): boolean {
  return safeTop > EDGE_MIN;
}

/** The part of the status bar's strip a header's fade holds whole: what a phone's header hands EdgeFade as its `strip`. The whole of it on a window without one. */
export function heldStrip(safeTop: number): number {
  return hasStatusBar(safeTop) ? Math.round(safeTop * STRIP_HOLD) : safeTop;
}

/**
 * The fade's height from the window's top, in points. THE one definition, for the chat's header and every tab's.
 * - A window with a status bar (a phone): the strip and `BELOW_STRIP` under it, never past the header's own foot (see `BELOW_STRIP`).
 * - A window with none (the web, the desktop apps, a phone on its side): the whole header, down to `REST_CLEAR` below its foot, where the first line rests.
 * Until the header has been measured (`foot` 0), or when its foot is no lower than the status bar's strip, it is that strip alone.
 */
export function fadeHeight(safeTop: number, foot = 0): number {
  const strip = stripHeight(safeTop);
  if (foot <= strip) return strip;
  const whole = Math.ceil(foot) + REST_CLEAR;
  return hasStatusBar(safeTop) ? Math.min(whole, Math.ceil(safeTop) + BELOW_STRIP) : whole;
}

/**
 * An iPhone's header blurs what passes under it, as well as dimming it (ui/EdgeBlur.ios.tsx; in other chat apps' headers
 * a message is still seen under the clock, out of focus, where ours was covered by the page's colour).
 * - `BLUR_DIM`: how much of the fade's own colour is left over the blur. Enough that the clock is read over a bright message; not a cover.
 * - `BLUR_BELOW`: how far below the fade's foot the blur reaches, where it is at its lightest, so focus comes back before the dim has gone.
 * - `BLUR_STEPS`: the blurs laid over each other, each by how far down the blur's height it reaches and how strong it is (expo-blur's 0 to 100). They add
 *   up toward the top. The lowest are the lightest: where a blur begins is the one place its edge could show across a line of text, and a blur of 1 or 2
 *   begins without one (four steps of 4 to 10 drew a line across a bubble).
 */
export const BLUR_DIM = 0.6;
export const BLUR_BELOW = 30;
export const BLUR_STEPS = [
  { reach: 1, intensity: 1 },
  { reach: 0.9, intensity: 2 },
  { reach: 0.8, intensity: 3 },
  { reach: 0.7, intensity: 4 },
  { reach: 0.58, intensity: 6 },
  { reach: 0.46, intensity: 8 },
  { reach: 0.34, intensity: 10 },
] as const;

/** The stops of a fade drawn over a blur: the same curve, `BLUR_DIM` of its strength. */
export function dimmedStops(stops: readonly FadeStop[], share: number = BLUR_DIM): FadeStop[] {
  return stops.map((s) => ({ at: s.at, alpha: Math.round(s.alpha * share * 10000) / 10000 }));
}
