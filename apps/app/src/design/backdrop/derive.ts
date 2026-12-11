/**
 * The treatment a picture needs before it can be the app's backdrop: how far it is dimmed (or lightened) and softened so that the app's words always
 * reach a fixed contrast over it, whatever the picture. A custom background passes through a filter that keeps
 * contrast and visibility intact on every component, so everything can be read and used. Pure.
 *
 *   const dim = needed(stats.whole.hi, "dark");   // the weakest veil under which white words read over the picture's lightest part
 *   passes(measure(bakedCopy), "dark");           // and the baked copy is measured again: the figure is proven, not assumed
 *
 * ./plan.ts puts the steps in their order for a picture (tint, soften, measure, then this), and holds a person's sliders to the floor.
 *
 * The rules (design: plans/custom-backgrounds.design.md):
 * - Words over the treated picture reach `TARGETS`: the main words 7:1, the softer ones 4.5:1, the faintest and the icons 3:1, against the lightest
 *   (white words) or darkest (dark words) parts of the picture a word could sit on (measure.ts `lo`, `hi`), not against its average.
 * - Dark look: a black veil over the picture, as strong as that takes. It is always possible.
 * - Light look: a white veil. A dark picture would need so much that nothing of it is left, so past `LIGHT_CAP` there is no light look: the picture
 *   keeps its dark one in both modes.
 * - A busy picture is softened: fine detail behind words hurts reading even where the contrast is there.
 * - What comes out is the FLOOR. A person may ask for more of either, never for less (./plan.ts `plan`, `settle`).
 */
import { parseColor } from "../color";

import { contrastOf, greyOf, luminanceOf, over } from "./luma";
import type { Stats } from "./measure";

/** The look a picture is treated for: white words over a dimmed picture, or dark words over a lightened one. */
export type Look = "dark" | "light";

/** The contrast the three strengths of word must reach: the main words, the softer ones, the faintest and the icons. `more`: Increase Contrast is on. */
export const TARGETS = { normal: [7, 4.5, 3], more: [10, 7, 4.5] } as const;
export type Strictness = keyof typeof TARGETS;

/**
 * The words drawn straight on a backdrop, strongest first (design/sky-theme.ts `skyColors` for the dark look: the page's words are white and its two
 * softer tones; the light scheme's own for the light look).
 */
export const WORDS: Record<Look, readonly [string, string, string]> = {
  dark: ["#FFFFFF", "rgba(236,238,255,0.86)", "rgba(236,238,255,0.7)"],
  light: ["#111217", "#5D5D68", "#6B6B75"],
};

/** The most a veil may be: past this the picture is a flat colour, and a dark look that still fails would be a bug in the words, not in the picture. */
export const MAX_DIM = 0.94;
/** The strongest white veil a light look may need. Past it the picture is washed out, and it keeps its dark look instead. */
export const LIGHT_CAP = 0.6;
/** Busyness (measure.ts `busy`) under which a picture is left sharp, and at which it gets the most softening. */
export const BUSY = { calm: 0.02, most: 0.12 } as const;
/** The most softening, as a share of the picture's shorter side (a blur's radius). */
export const MAX_BLUR = 0.022;
/** A little more than the bare figure, for what the baking rounds off (a picture is saved as a JPEG, and softened by each platform's own blur). */
export const MARGIN = 1.04;

/** A wash of one colour over the picture: `strength` 0 (none) to `MAX_TINT`. */
export type Tint = { color: string; strength: number };
/** The strongest tint: past this the picture is the colour. */
export const MAX_TINT = 0.35;
/**
 * The most grain: a fine speckle drawn over the picture, under its veil (ui/PhotoScene.tsx). A speck is white or black at up to this strength, so
 * this is also how far the grain can lift or lower any one point of the picture, which is what the floors allow for (`liftOf`).
 */
export const MAX_GRAIN = 0.14;

export type Treatment = {
  look: Look;
  /** The veil's strength, 0 to 1: black over the picture for the dark look, white for the light one. */
  dim: number;
  /** The softening: a blur's radius as a share of the picture's shorter side. */
  blur: number;
};

/** A veil of strength `dim` over a grey channel (0 to 255): toward black for the dark look, toward white for the light one, as a screen lays it. */
export function veiled(grey: number, dim: number, look: Look): number {
  return look === "dark" ? grey * (1 - dim) : grey + (255 - grey) * dim;
}

/** The lowest contrast any of `words` has against its target, as a share of the target (1 or more: every word reaches its own), over a grey ground. */
function headroom(grey: number, words: readonly string[], targets: readonly number[]): number {
  let least = Number.POSITIVE_INFINITY;
  words.forEach((word, i) => {
    const { rgb, a } = parseColor(word);
    const seen = over([rgb[0], rgb[1], rgb[2]], a, [grey, grey, grey]);
    const ratio = contrastOf(luminanceOf(seen[0], seen[1], seen[2]), luminanceOf(grey, grey, grey));
    least = Math.min(least, ratio / (targets[i] ?? 1));
  });
  return least;
}

/** Whether words of `look` reach their targets over a ground whose hardest part has luminance `extreme`. */
function reads(extreme: number, look: Look, strict: Strictness, words: readonly string[], margin = 1): boolean {
  return headroom(greyOf(extreme), words, TARGETS[strict]) >= margin;
}

/** The weakest veil under which words of `look` reach their targets over a part of luminance `extreme`. `MAX_DIM` when none short of it does. */
export function needed(extreme: number, look: Look, strict: Strictness = "normal", words: readonly string[] = WORDS[look]): number {
  const grey = greyOf(extreme);
  const ok = (dim: number) => headroom(veiled(grey, dim, look), words, TARGETS[strict]) >= MARGIN;
  if (ok(0)) return 0;
  if (!ok(MAX_DIM)) return MAX_DIM;
  let lo = 0;
  let hi = MAX_DIM;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) hi = mid;
    else lo = mid;
  }
  // rounded UP to a thousandth: a floor must never round under what it stands for
  return Math.min(MAX_DIM, Math.ceil(hi * 1000) / 1000);
}

/**
 * The hardest ground the floors leave under the page's words, as a grey channel (0 to 255): the lightest a dimmed picture's parts may be for the dark
 * look, the darkest a lightened one's for the light look. Every treated picture's hardest part is at or inside it, so a colour that reads over this
 * grey reads over any picture (design/sky-theme.ts holds the page's coloured words to it).
 */
export function hardestGround(look: Look, strict: Strictness = "normal"): number {
  const ok = (grey: number) => headroom(grey, WORDS[look], TARGETS[strict]) >= 1;
  // the words read at one end (black for the dark look, white for the light one) and stop reading somewhere toward the other
  let good = look === "dark" ? 0 : 255;
  let bad = look === "dark" ? 255 : 0;
  for (let i = 0; i < 30; i++) {
    const mid = (good + bad) / 2;
    if (ok(mid)) good = mid;
    else bad = mid;
  }
  return good;
}

/**
 * `word` moved toward `toward` (white over a dimmed picture, the scheme's darkest over a lightened one) just far enough to reach `target` over the
 * hardest ground of `look`: unchanged where it already does. For the page's words in a colour (a link, a status line), which the floors were not
 * worked out for.
 */
export function heldTo(word: string, look: Look, target: number, mix: (from: string, to: string, share: number) => string, toward: string): string {
  const grey = hardestGround(look);
  const reaches = (color: string) => headroom(grey, [color], [target]) >= 1;
  if (reaches(word)) return word;
  for (let share = 0.04; share < 1; share += 0.04) {
    const moved = mix(word, toward, share);
    if (reaches(moved)) return moved;
  }
  return toward;
}

/** The softening a picture of this busyness gets: none while it is calm, the most from `BUSY.most` on. */
export function softening(busy: number): number {
  const t = Math.min(1, Math.max(0, (busy - BUSY.calm) / (BUSY.most - BUSY.calm)));
  return Math.round(t * MAX_BLUR * 10000) / 10000;
}

/**
 * Whether words of `look` reach their targets over a picture whose darkest and lightest parts are `whole`. `margin`: how far past the bare targets
 * (1 for a picture already baked; `MARGIN` while planning one).
 */
export function readsOver(
  whole: { lo: number; hi: number },
  look: Look,
  strict: Strictness = "normal",
  words: readonly string[] = WORDS[look],
  margin = 1,
): boolean {
  return reads(look === "dark" ? whole.hi : whole.lo, look, strict, words, margin);
}

/** Whether a picture as it now is (measured AFTER its treatment was baked in) lets words of `look` reach their targets everywhere. */
export function passes(stats: Stats, look: Look, strict: Strictness = "normal", words: readonly string[] = WORDS[look]): boolean {
  return readsOver(stats.whole, look, strict, words);
}

/** Two veils of the same kind, one over the other, as one veil's strength. */
export function compose(first: number, second: number): number {
  return 1 - (1 - first) * (1 - second);
}

/**
 * How far grain and dithering can move one point of a picture toward white or toward black, 0 to 1. Grain's speck is white or black at the grain's
 * strength; a dithered point is pushed all the way to an end at full strength (./dither.ts). Both leave a patch's mean where it was, but a word is
 * read against the points behind it, so the floors are worked out as if a whole patch could be moved this far (./plan.ts): never less safe.
 */
export function liftOf(grain = 0, dither = 0): number {
  const g = Math.min(MAX_GRAIN, Math.max(0, Number.isFinite(grain) ? grain : 0));
  const d = Math.min(1, Math.max(0, Number.isFinite(dither) ? dither : 0));
  return 1 - (1 - g) * (1 - d);
}

/** The one veil a picture is drawn under: a colour and how strongly it is laid. */
export type Veil = { color: string; alpha: number };

/**
 * A look's veil with a person's tint in it, as one veil. A wash of the tint's colour over the picture and then the look's black or white veil over
 * that is the same picture as this single colour at this single strength, so the tint costs no second layer and no second copy of the picture:
 *
 *   (p·(1 − s) + c·s)·(1 − d) + end·d  =  p·(1 − a) + colour·a      with a = 1 − (1 − s)(1 − d)
 */
export function veilOf(dim: number, look: Look, tint: Tint | null = null): Veil {
  const d = Math.min(1, Math.max(0, dim));
  const end = look === "dark" ? 0 : 255;
  const s = tint === null ? 0 : Math.min(MAX_TINT, Math.max(0, tint.strength));
  const alpha = 1 - (1 - s) * (1 - d);
  if (!(alpha > 0)) return { color: look === "dark" ? "#000000" : "#FFFFFF", alpha: 0 };
  const c = tint === null || s === 0 ? [0, 0, 0] : parseColor(tint.color).rgb;
  const mix = (k: number) => Math.round(Math.min(255, Math.max(0, ((c[k] ?? 0) * s * (1 - d) + end * d) / alpha)));
  const hex = (v: number) => v.toString(16).padStart(2, "0").toUpperCase();
  return { color: `#${hex(mix(0))}${hex(mix(1))}${hex(mix(2))}`, alpha };
}
