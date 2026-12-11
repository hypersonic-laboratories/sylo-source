/**
 * The app's panels over a person's own picture, on a computer: the rail, the sidebar, the cards, the round buttons and Sylo's bubbles. They used
 * to stay black whatever the picture; a person now has a say over transparency and tint, so the app's theme follows their picture, with the edge
 * cases handled. A phone keeps its own (its bars are
 * glass already, and "the black is completely fine" there): this is the web's and the desktop app's only.
 *
 * Two choices, each 0 to 1 (Settings → Appearance, while a picture is the background):
 *
 * - **Tint**: how much of the picture's own colour the panels take. Its hue, never its lightness: a panel keeps the lightness of the scheme's own,
 *   so its words read as they always did. A grey picture has no colour to give, and the panels stay as they are.
 * - **See-through**: how much of the picture shows through the rail, the sidebar and the cards (blurred where a panel is large). Never all of it:
 *   `MAX_CLEAR`. And never so much that a word on a panel stops reading: the panel's own colour is held as opaque as the hardest part of any picture
 *   needs (./derive.ts `hardestGround`, the worst a treated picture may be), checked over a grey of that lightness and over strong colours of it.
 *
 * Words on a panel are held to the page's own targets (./derive.ts `TARGETS`): 7:1 for the main words, 4.5:1 for the softer, 3:1 for the faintest.
 * Pure: ./panels.test.ts walks it over many pictures, both looks and every choice.
 */
import { parseColor, rgbToHex } from "../color";

import { hardestGround, type Look, TARGETS } from "./derive";
import { contrastOf, fromLinear, luminanceOf, over, toLinear } from "./luma";

export type PanelChoice = { tint: number; clear: number };

/** What a person who never chose gets: the picture's colour in the panels, half way, and nothing seen through them. */
export const DEFAULT_PANELS: PanelChoice = { tint: 0.5, clear: 0 };
/** The most of the picture a panel lets through: past it a panel stops reading as a surface. */
export const MAX_CLEAR = 0.6;
/** The most colour a panel takes from the picture (oklab chroma): a wash, never a coloured slab. */
export const MAX_CHROMA = 0.08;
/** Under this chroma a picture is grey: no hue to give. */
const GREY = 0.012;

type RGB = [number, number, number];

/** A choice as kept, made safe: each in 0 to 1, a missing or broken one as never chosen. */
export function panelChoiceOf(tint: unknown, clear: unknown): PanelChoice {
  const safe = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);
  return { tint: safe(tint, DEFAULT_PANELS.tint), clear: safe(clear, DEFAULT_PANELS.clear) };
}

// ── oklab, for the hue (./../color.ts mixes in it; the hue is taken here)
const lin = (c: number) => toLinear(c);
function toLab([r8, g8, b8]: RGB): RGB {
  const r = lin(r8);
  const g = lin(g8);
  const b = lin(b8);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function fromLab([L, A, B]: RGB): RGB {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const ch = (v: number) => Math.round(Math.min(255, Math.max(0, fromLinear(v))));
  return [
    ch(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    ch(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    ch(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const lum = (c: RGB) => luminanceOf(c[0], c[1], c[2]);

/** The contrast of `word` (which may be see-through) laid over the solid `ground`. */
function contrastOver(word: string, ground: RGB): number {
  const { rgb, a } = parseColor(word);
  const seen = over([rgb[0], rgb[1], rgb[2]], a, ground);
  return contrastOf(lum(seen as RGB), lum(ground));
}

/** Whether every word reaches its target over `ground` (strongest word first; a word past the targets is held to the last one). */
export function wordsRead(words: readonly string[], ground: RGB): boolean {
  const targets = TARGETS.normal;
  return words.every((w, i) => contrastOver(w, ground) >= (targets[Math.min(i, targets.length - 1)] ?? 3));
}

/**
 * `panel` (a solid colour) washed with the hue of `picture` at `tint`, keeping the panel's own lightness: the hue is turned toward the picture's, and
 * as much of its colour as the tint asks (at most `MAX_CHROMA`), and less where the words on it would read less than they must.
 */
export function tinted(panel: string, picture: string, tint: number, words: readonly string[]): string {
  const base = parseColor(panel);
  const pic = toLab(parseColor(picture).rgb as RGB);
  const chroma = Math.hypot(pic[1], pic[2]);
  if (tint <= 0 || chroma < GREY || base.a < 1) return panel;
  const [L, a0, b0] = toLab(base.rgb as RGB);
  const wash = (share: number): RGB => {
    const c = Math.min(chroma, MAX_CHROMA) * share;
    return fromLab([L, a0 + (pic[1] / chroma) * c, b0 + (pic[2] / chroma) * c]);
  };
  // a coloured panel's lightness drifts a little from the grey one's: the wash is eased back until its words read as they must
  for (let share = Math.min(1, tint); share > 0.02; share -= 0.1) {
    const washed = wash(share);
    if (wordsRead(words, washed)) return rgbToHex(washed);
  }
  return panel;
}

/**
 * The grounds a see-through panel may lie over: the hardest a treated picture may be for `look` (its lightest part for the dark look, its darkest for
 * the light one), as a grey and as six strong colours of that same luminance. Laying a colour over a picture is done by a screen in its own channels,
 * not in light, so a strong colour under a light panel can come out darker than a grey of its luminance would: those are tried too.
 */
export function hardGrounds(look: Look): RGB[] {
  const grey = hardestGround(look);
  const target = lum([grey, grey, grey]);
  const hues: RGB[] = [
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
    [255, 255, 0],
    [0, 255, 255],
    [255, 0, 255],
  ];
  // each hue moved toward black or white, in light, until it has the target's luminance (a hue too dark to reach it is taken at its brightest)
  const toward = (hue: RGB, end: number, share: number): RGB => hue.map((c) => fromLinear(lin(c) + (lin(end) - lin(c)) * share)) as RGB;
  const matched = hues.map((hue) => {
    const end = lum(hue) > target ? 0 : 255;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      const l = lum(toward(hue, end, mid));
      if (end === 0 ? l > target : l < target) lo = mid;
      else hi = mid;
    }
    return toward(hue, end, hi);
  });
  return [[grey, grey, grey], ...matched];
}

/**
 * How opaque a panel of colour `panel` is drawn for `clear`: `1 - clear × MAX_CLEAR`, made more opaque, a step at a time, until its words read over
 * every hard ground of `look`. 1 when no see-through reads (a panel is never less readable than a solid one).
 */
export function panelAlpha(panel: string, clear: number, look: Look, words: readonly string[]): number {
  const want = 1 - Math.min(1, Math.max(0, clear)) * MAX_CLEAR;
  if (want >= 1) return 1;
  const solid = parseColor(panel).rgb as RGB;
  const grounds = hardGrounds(look);
  const reads = (alpha: number) => grounds.every((g) => wordsRead(words, over(solid, alpha, g) as RGB));
  for (let alpha = want; alpha < 1; alpha += 0.02) {
    if (reads(alpha)) return Math.round(alpha * 1000) / 1000;
  }
  return 1;
}

/** A solid colour drawn at `alpha`, as a colour string (solid itself at 1). */
export function atAlpha(color: string, alpha: number): string {
  if (alpha >= 1) return color;
  const [r, g, b] = parseColor(color).rgb.map((v) => Math.round(v));
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Whether a colour lets what is behind it show: what asks a panel to blur what it covers. */
export function seeThrough(color: string): boolean {
  return parseColor(color).a < 1;
}

/** What a see-through rail or sidebar does to the picture under it, as CSS: blurred, so only its colour and light come through, never its lines. */
export const FRAME_BLUR = "blur(28px) saturate(1.25)";

/** The CSS `backdrop-filter` for a frame of colour `ground`: the blur where it is see-through, none where it is solid. */
export function frameFilter(ground: string): string {
  return seeThrough(ground) ? FRAME_BLUR : "none";
}
