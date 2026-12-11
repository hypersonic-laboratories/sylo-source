/**
 * What every header fade must be, checked on the stops a phone, the web or the desktop DRAWS (`drawnStops`, the list EdgeFade hands its gradient), for a
 * status bar `strip` points tall and a fade `height` points tall (tests only; the app never imports this). The bar: messages stay sharp and
 * fade into the page's colour through one smooth eased gradient, with nothing darker than the page at the top and no band.
 *
 * A fade under a status bar (a phone) may hold the page's colour flat over that strip, so no word reads under the clock. That
 * flat run is the only plateau allowed, and it is bounded here by numbers written down in this file, not read from the code under test: at most the
 * strip, at most 60% of the fade, and nothing of a line showing in it (the page's colour whole, alpha 1: not even a faint ghost). Below it the fade must keep falling, as smoothly as the web's whole fade is over the same
 * length. A guard that read its bounds from the code would pass whatever the code drew.
 *
 * `edgeFadeCurve.ts` draws it; top-edge.test.ts (the chat's heights), nav/tab-edge.test.ts (the tabs'), edgeFade.test.ts (the curve) and edgeFade.render.test.ts
 * (a browser) all call this, so there is one bar.
 */
import { expect } from "vitest";

import { MEASURED_SHOWS, PHONE_STRIP_SHOWS, SHOWS_OVER_TOLERANCE, SHOWS_UNDER_TOLERANCE } from "./edgeFade.measured.ts";
import { alphaAtPoints, drawnStops, type FadeStop, fadeStops, MAX_STEP_PER_PERCENT } from "./edgeFadeCurve.ts";

/** The most of a fade's height a held strip may take (written here, on purpose: raising it in edgeFadeCurve.ts must turn a guard red). */
export const HOLD_SHARE_CAP = 0.6;
/** The most the fade's colour covers a message anywhere: the page's colour whole (alpha 1 is the page itself, so it can never be darker than it). */
export const TOP_ALPHA_CAP = 1;

/** The length, in points, of the flat run the fade opens with (0 when it begins to fall at once). */
export function holdPoints(stops: readonly FadeStop[], height: number): number {
  const first = stops[0]?.alpha ?? 0;
  let end = 0;
  for (const s of stops) {
    if (Math.abs(s.alpha - first) > 1e-9) break;
    end = s.at;
  }
  return end * height;
}

/** The largest change of slope (alpha per point) between two neighbouring straight pieces of the drawn gradient: the crease the eye could catch. */
export function widestCrease(stops: readonly FadeStop[], height: number): number {
  let worst = 0;
  let before: number | undefined;
  for (let i = 1; i < stops.length; i++) {
    const slope = (stops[i - 1].alpha - stops[i].alpha) / ((stops[i].at - stops[i - 1].at) * height);
    if (before !== undefined) worst = Math.max(worst, Math.abs(slope - before));
    before = slope;
  }
  return worst;
}

/** The steepest the gradient is anywhere, in alpha per point. */
export function steepest(stops: readonly FadeStop[], height: number): number {
  let worst = 0;
  for (let i = 1; i < stops.length; i++) worst = Math.max(worst, (stops[i - 1].alpha - stops[i].alpha) / ((stops[i].at - stops[i - 1].at) * height));
  return worst;
}

/** How much wider than the web's own crease, over the same length, a join with a held strip may make one: a ramp that starts from a flat run cannot be smoother than a curve that does not. */
export const CREASE_RATIO = 1.5;

/**
 * Every rule of the header fade, on the stops drawn for `strip` and `height`. `label` names the case in a failure ("safe 62, 189 pt").
 */
export function expectHeaderFade(strip: number, height: number, label: string): void {
  const stops = drawnStops("top", strip, height);
  const at = (y: number) => alphaAtPoints(y, height, stops);
  const hold = holdPoints(stops, height);
  const rest = height - hold;
  const where = `${label}: strip ${strip}, ${height} pt`;

  // the list itself: top to foot in order, the page's colour only (alpha from 0 to 1), landing on nothing
  expect(stops[0]?.at, where).toBe(0);
  expect(stops[stops.length - 1]?.at, where).toBe(1);
  expect(stops[stops.length - 1]?.alpha, where).toBe(0);
  expect(
    stops.map((s) => s.at),
    where,
  ).toEqual([...stops.map((s) => s.at)].sort((a, b) => a - b));
  for (const s of stops) {
    expect(s.alpha, where).toBeLessThanOrEqual(TOP_ALPHA_CAP);
    expect(s.alpha, where).toBeGreaterThanOrEqual(0);
  }
  expect(at(0), where).toBe(TOP_ALPHA_CAP);
  expect(at(height), where).toBe(0);

  // the one plateau: over the status bar's strip, and no longer than the strip, nor than 60% of the fade; and under a status bar it does cover the strip (as far as 60% allows)
  expect(hold, `${where}: the flat hold is no taller than the strip`).toBeLessThanOrEqual(strip + 1e-6);
  expect(hold, `${where}: the flat hold is at most ${HOLD_SHARE_CAP * 100}% of the fade`).toBeLessThanOrEqual(HOLD_SHARE_CAP * height + 1e-6);
  expect(hold, `${where}: the strip is held`).toBeGreaterThanOrEqual(Math.min(strip, HOLD_SHARE_CAP * height) - 0.01);
  // nothing of a line shows anywhere in the strip, not a ghost of a few percent (the stops are exact, so nothing is read through rounding): the clock has bare page under it
  for (let y = 0; y <= hold; y += 0.5) expect(1 - at(y), `${where}: shows in the strip at ${y}`).toBeLessThanOrEqual(PHONE_STRIP_SHOWS);
  // and the strip is the whole strip: the first drawn stop that lets anything through is at the strip's foot, not above it
  const firstShowing = stops.find((s) => s.alpha < 1);
  expect((firstShowing?.at ?? 1) * height, `${where}: the page's colour is whole down to the strip's foot`).toBeGreaterThanOrEqual(
    Math.min(strip, HOLD_SHARE_CAP * height) - 0.01,
  );

  // falling, always
  let prev = Number.POSITIVE_INFINITY;
  for (let y = 0; y <= height; y += 0.5) {
    expect(at(y), `${where}: rises at ${y}`).toBeLessThanOrEqual(prev + 1e-9);
    prev = at(y);
  }

  // no plateau below the strip: the ramp drops by more than 0.02 over every tenth of what is left of it
  for (let y = hold; y + rest / 10 <= height + 1e-9; y += rest / 20)
    expect(at(y) - at(y + rest / 10), `${where}: a plateau below the strip at ${y}`).toBeGreaterThan(0.02);

  // smooth, per point: nowhere steeper than the web's fade would be over the ramp's own length (the bound of 1% of it, per point), nor any crease wider than the web's
  const perPoint = (MAX_STEP_PER_PERCENT * 100) / rest;
  for (let y = 0; y < height; y += 0.5) {
    const slope = (at(y) - at(Math.min(height, y + 0.5))) / Math.min(0.5, height - y);
    expect(slope, `${where}: too steep at ${y}`).toBeLessThanOrEqual(perPoint);
  }
  const web = fadeStops();
  expect(steepest(stops, height), `${where}: steepest`).toBeLessThanOrEqual(perPoint);
  expect(widestCrease(stops, height), `${where}: widest crease`).toBeLessThanOrEqual(widestCrease(web, rest) * CREASE_RATIO);

  // the measured ramp, from the strip's foot: never more of a message in view than measured at the same depth of the ramp, never so little that it is a band
  for (const m of MEASURED_SHOWS) {
    const shows = 1 - at(hold + m.at * rest);
    expect(shows, `${where}: measured ${m.at}`).toBeLessThanOrEqual(m.shows + SHOWS_OVER_TOLERANCE);
    expect(shows, `${where}: measured ${m.at}`).toBeGreaterThanOrEqual(m.shows - SHOWS_UNDER_TOLERANCE);
  }
}
