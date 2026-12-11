/**
 * A picture's treatment, worked out in the order it is baked: the tint, the softening, and only then the veil, measured on the tinted and softened
 * picture. The order matters: softening spreads a small bright or dark spot (too small to count on its own) into a smudge large enough for a word to
 * sit on, so a veil worked out before it can come up short. Five hundred random pictures found that; they run in ./backdrop.test.ts on every change.
 *
 *   const p = plan(smallCopy);                               // the floor: p.dark always, p.light where the picture has a light look
 *   const mine = plan(smallCopy, { tint, blur: 0.03 });      // the floor for a person's own tint and softening
 *   const kept = settle(mine.dark, { dim: 0.1 });            // their Dim slider, never under it
 */
import { LIGHT_CAP, type Look, liftOf, MARGIN, MAX_BLUR, MAX_DIM, readsOver, type Strictness, softening, type Treatment } from "./derive";
import { type Focal, zoomOf } from "./fit";
import { extremes, measure, type Pixels, type Stats } from "./measure";
import { partShown, scaledFor } from "./near";
import { averaged } from "./shrink";
import { lifted, softened, type Tint, tinted, veil } from "./treat";

/** The page's colour under a see-through picture's clear parts: what each look flattens it onto. */
export const MATTE: Record<Look, string> = { dark: "#000000", light: "#FFFFFF" };

/** The most softening a person may ask for: twice what the busiest picture is given. */
export const MOST_BLUR = MAX_BLUR * 2;

export type Plan = {
  /** The least softening this picture gets (a busy one more), whatever is asked. */
  blurFloor: number;
  /** The dark look: always there. Its `dim` is the floor for the tint and softening it was planned with. */
  dark: Treatment;
  /** The light look, or null: a picture too dark to lighten keeps its dark look in both modes. */
  light: Treatment | null;
  /**
   * The veil each look needs when the device asks for more contrast (./derive.ts `TARGETS.more`), for the same tint and softening: what the app
   * draws then, whatever the person's own Dim. No light look at that strength: null.
   */
  more: { dark: number; light: number | null };
  /** The picture's figures as each look measures it (tinted and softened, on that look's page colour), for the fades and the tint swatches. */
  stats: Record<Look, Stats>;
};

/**
 * The weakest veil under which words of `look` read over the (tinted, softened) picture: found on its own pixels, veil by veil, not from a figure. A
 * white veil lifts a strong colour less than it lifts a grey of the same luminance, so a figure alone promised more than the pixels gave.
 */
function floorDim(soft: Pixels, look: Look, strict: Strictness): number {
  const ok = (dim: number) => readsOver(extremes(veil(soft, dim, look), MATTE[look]), look, strict, undefined, MARGIN);
  if (ok(0)) return 0;
  if (!ok(MAX_DIM)) return MAX_DIM;
  let lo = 0;
  let hi = MAX_DIM;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) hi = mid;
    else lo = mid;
  }
  // rounded UP to a thousandth, and tried: a floor must never round under what it stands for
  let dim = Math.min(MAX_DIM, Math.ceil(hi * 1000) / 1000);
  while (dim < MAX_DIM && !ok(dim)) dim = Math.min(MAX_DIM, dim + 0.001);
  return dim;
}

/** The longer side of the part of a zoomed picture the floors are worked out on: the measured copy's own (./import.ts `SMALL_LONG`). */
const PART_LONG = 64;

/** The last picture softened for a plan: an editor asks for the same softening again each time grain, dithering or the framing moves. */
let lastSoft: { of: Pixels; tint: string; blur: number; soft: Pixels } | null = null;
function softFine(fine: Pixels, of: Pixels, tint: Tint | null, blur: number): Pixels {
  const key = tint === null ? "" : `${tint.color}@${tint.strength}`;
  if (lastSoft !== null && lastSoft.of === of && lastSoft.tint === key && lastSoft.blur === blur) return lastSoft.soft;
  const soft = softened(fine, blur);
  lastSoft = { of, tint: key, blur, soft };
  return soft;
}

/**
 * A picture's floors. `tint` and `blur`: a person's own (the blur is held between this picture's floor and the most there is). `grain` and `dither`:
 * theirs too; both can move a point of the picture toward white or black, so the veil is worked out as if a whole patch were moved that far.
 *
 * `mid`: a middling copy of the same picture (./import.ts `MID_LONG`), which every real picture has. The softening is then laid on IT and averaged
 * down to the measured copy, as the copy a person sees is softened and then seen by patches. Laid on the measured copy itself, a softening is a
 * whole patch or nothing (a patch is a thirty-sixth of a phone picture's width, the softening about a fiftieth), which smoothed a striped or dotted
 * picture far more than the shown one is and left its floor short: white words measured 5.4:1 over the app's own striped test picture. The floors
 * are the softened copy's and the unsoftened one's, whichever asks for more (see `grounds` below).
 *
 * `focal`: where the person looks, and how far in they zoomed. Zoomed in (with `mid`), the floors are the whole picture's and those of the part the
 * zoom shows (./near.ts), whichever asks for more, so zooming in on a bright or busy corner is as readable as the rest.
 */
export function plan(
  px: Pixels,
  opts: { tint?: Tint | null; blur?: number; grain?: number; dither?: number; strict?: Strictness; mid?: Pixels; focal?: Focal } = {},
): Plan {
  const strict = opts.strict ?? "normal";
  const tint = opts.tint ?? null;
  const base = tinted(px, tint);
  const fine = opts.mid === undefined ? null : tinted(opts.mid, tint);
  const focal = opts.focal ?? { x: 0.5, y: 0.5 };
  const zoom = fine === null ? 1 : zoomOf(focal);
  // how busy it is decides the least softening, on the page colour that shows more of it
  const busyFloor = (of: Pixels) => Math.max(softening(measure(of, MATTE.dark).busy), softening(measure(of, MATTE.light).busy));
  // the part's own softening is a share of ITS shorter side; as a share of the whole picture's it is that over the zoom (rounded up: a floor)
  const sharp = fine === null || zoom <= 1 ? null : partShown(scaledFor(fine, focal, PART_LONG), focal);
  const partFloor = sharp === null ? 0 : Math.ceil((busyFloor(sharp) / zoom) * 10000) / 10000;
  const blurFloor = Math.max(busyFloor(base), partFloor);
  const asked = opts.blur !== undefined && Number.isFinite(opts.blur) ? opts.blur : blurFloor;
  const blur = Math.min(MOST_BLUR, Math.max(blurFloor, asked));
  // the picture as it is shown: softened at a size where the softening is several pixels, then seen by patches
  const shown = fine === null || opts.mid === undefined ? null : softFine(fine, opts.mid, tint, blur);
  const soft = shown === null ? softened(base, blur) : averaged(shown, { width: px.width, height: px.height });
  // the part a zoom shows, cut from the whole picture AFTER its softening, which is the whole picture's
  const part = shown === null || zoom <= 1 ? null : partShown(scaledFor(shown, focal, PART_LONG), focal);
  const stats = { dark: measure(soft, MATTE.dark), light: measure(soft, MATTE.light) };
  const lift = liftOf(opts.grain, opts.dither);
  // Every copy the floors answer for. The picture softened, and the picture as it is: the copy on show is softened by a phone's or a browser's own
  // code at its own size, which comes out a little more or less soft than any small copy of it can say, and a hard pattern (stripes, dots) shows
  // the difference at once (planned on the softened copy alone, white words measured 6.96:1 over the striped test picture: a hair under). Both ends
  // are needed: softening spreads a spot too small to count into a patch a word sits on, and it smooths a pattern that unsoftened is the harder.
  // Zoomed in, the part the zoom shows, both ways too.
  const grounds = [soft, ...(soft !== base ? [base] : []), ...(part === null ? [] : [part]), ...(sharp === null ? [] : [sharp])];
  const floor = (look: Look, strictness: Strictness) => Math.max(...grounds.map((ground) => floorDim(lifted(ground, lift, look), look, strictness)));
  const wash = floor("light", strict);
  const washMore = strict === "more" ? wash : floor("light", "more");
  const dim = floor("dark", strict);
  return {
    more: {
      dark: strict === "more" ? dim : floor("dark", "more"),
      light: wash <= LIGHT_CAP && washMore <= LIGHT_CAP ? washMore : null,
    },
    blurFloor,
    dark: { look: "dark", dim, blur },
    light: wash <= LIGHT_CAP ? { look: "light", dim: wash, blur } : null,
    stats,
  };
}

/** A look's treatment with a person's Dim in it: never under the floor it was planned with, never past the most there is. */
export function settle(floor: Treatment, wanted: { dim?: number }): Treatment {
  const dim = wanted.dim !== undefined && Number.isFinite(wanted.dim) ? wanted.dim : floor.dim;
  return { ...floor, dim: Math.min(MAX_DIM, Math.max(floor.dim, dim)) };
}
