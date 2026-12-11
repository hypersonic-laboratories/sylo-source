/**
 * A person's own picture made into the app's background: the steps, with no phone and no browser in them. What reads a file and writes one is handed
 * in (`Opened`: a browser's canvas in features/settings/background/open-picture.ts, a phone's image tools in its .native twin), so the order, the
 * sizes and the refusals are one piece of code that a test walks through.
 *
 *   const made = await importPicture(await openPicture(file, MATTE.dark));
 *   if (made.ok) useBackdrop.getState().set(made.photo);   // made.original: the tidy picture, kept so it can be edited again
 *
 * 1. Refuse what cannot be handled (unreadable; larger than `MOST_PIXELS`).
 * 2. Keep a tidy copy: upright, re-encoded (which leaves the camera's hidden details behind), its longer side `STORED_LONG` at most.
 * 3. Measure a small copy and plan it (./plan.ts): how much it is softened and dimmed for each look. The small copy is averaged down here from a
 *    middling one (./shrink.ts), so it is the same picture on every platform.
 * 4. Where the plan softens it, make the copy that is shown: softened once, here, so nothing blurs while the app runs (Android and the web have no
 *    cheap live blur). A softened picture has no fine detail, so that copy is kept smaller, by how soft it is. A phone softens with its own
 *    graphics code (`Opened.soft`): the passes in ./soften8.ts took about three seconds for a million pixels in a phone's JavaScript.
 * 5. A small, heavily blurred copy for the window around the picture on a computer (ui/photo-place.ts).
 */
import type { BackdropPhoto } from "../backdrop-store";
import { dither8 } from "./dither";
import type { Size } from "./fit";
import type { Pixels } from "./measure";
import { plan } from "./plan";
import { pngDataUri } from "./png";
import { recordOf } from "./record";
import { averaged } from "./shrink";
import { radiusFor, sigmaFor, soften8 } from "./soften8";
import { softened } from "./treat";

/** The longer side of the picture that is kept, at most: a 2560 × 1440 screen's, and more than a phone shows. */
export const STORED_LONG = 2560;
/**
 * The longer side of the copy that is measured: the floors are for patches a word can sit on, not for fine detail. A phone's picture comes out 32
 * across, a patch about 13 points wide on the phone: the size the floors were proven at (./backdrop.test.ts).
 */
export const SMALL_LONG = 64;
/** The longer side of the small picture a background is listed by (the Appearance page's tiles): kept in its record, so listing opens no file. */
export const THUMB_LONG = 112;
/** The longer side of the copy the measured one is averaged down from: what a phone or a browser is asked to shrink the picture to itself. */
export const MID_LONG = 384;
/** The shorter side of the softened copy, at most: enough that the lightest softening is still seen sharp-edged on a phone. */
export const SOFT_SHORT = 1080;
/** The softened copy is kept large enough that its softening is this many of its own pixels: under that, enlarging it shows steps. */
export const SOFT_RADIUS = 9;
/** How soft the copy around the picture is: only its colours are left. */
export const SURROUND_BLUR = 0.22;
/**
 * The shorter side of a dithered copy, at most: a dot of the pattern is then about a point on a phone, which is what makes dithering a look (dots
 * the eye can find) and not a shimmer of single pixels.
 */
export const DITHER_SHORT = 420;
/** A picture with more pixels than this is refused: opening it could take the app down. */
export const MOST_PIXELS = 120_000_000;

/** A picture that has been opened: upright, and able to give itself at any size. */
export type Opened = {
  width: number;
  height: number;
  /** The tidy copy: upright, re-encoded, at `size` or as near as it makes it. Where it is, and the size it came out. */
  keep(size: Size): Promise<{ uri: string; width: number; height: number }>;
  /** Its pixels at `size`, its clear parts flattened onto the page's colour. */
  pixels(size: Size): Promise<{ width: number; height: number; data: Uint8Array | Uint8ClampedArray }>;
  /**
   * Where the platform softens faster than ./soften8.ts does (a phone): the picture at `size`, softened by `sigma` of that copy's own pixels (a bell
   * curve's spread), as a file. Where it is. Without it, `pixels`, `soften8` and `encode` do the same.
   */
  soft?(size: Size, sigma: number): Promise<string>;
  /** The same, as pixels: for a copy that is worked on further before it is written (dithered). */
  softPixels?(size: Size, sigma: number): Promise<{ width: number; height: number; data: Uint8Array | Uint8ClampedArray }>;
  /** Pixels as a picture file. Where it is. `exact`: every pixel as it is given (a dithered copy's dots would be smeared by a JPEG). */
  encode(px: { width: number; height: number; data: Uint8Array | Uint8ClampedArray }, exact?: boolean): Promise<string>;
  /** Lets go of what opening it took. */
  close(): void;
};

export type Imported =
  | {
      ok: true;
      photo: BackdropPhoto;
      /** The tidy picture, unsoftened: what an editor opens again. The same file as `photo.uri` for a picture that needed no softening. */
      original: string;
    }
  | {
      ok: false;
      why: "unreadable" | "too-large";
      /** Files made before it failed (the tidy copy, a softened one): the caller lets them go, as they are the picture in the clear. */
      leftover?: string[];
    };

/** `size` scaled so its longer side is `long` at most: never enlarged, never under a pixel. */
export function within(size: Size, long: number): Size {
  const scale = Math.min(1, long / Math.max(size.width, size.height));
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) };
}

/**
 * The size of the softened copy for a softening of `blur` (a share of the shorter side): small enough to be cheap, large enough that its softening
 * is `SOFT_RADIUS` of its own pixels, and never larger than the kept picture or `SOFT_SHORT`.
 */
export function softSize(stored: Size, blur: number): Size {
  const short = Math.min(stored.width, stored.height);
  const wanted = Math.min(short, SOFT_SHORT, Math.max(64, Math.ceil(SOFT_RADIUS / Math.max(blur, 1e-6))));
  const scale = wanted / short;
  return { width: Math.max(1, Math.round(stored.width * scale)), height: Math.max(1, Math.round(stored.height * scale)) };
}

/** The size of a dithered copy: the picture's shape, its shorter side `DITHER_SHORT` at most. */
export function ditherSize(stored: Size): Size {
  const scale = Math.min(1, DITHER_SHORT / Math.min(stored.width, stored.height));
  return { width: Math.max(1, Math.round(stored.width * scale)), height: Math.max(1, Math.round(stored.height * scale)) };
}

/** The picture's small measured copy: what its floors are planned on, the same on every platform (averaged down here, ./shrink.ts). */
export async function smallOf(opened: Pick<Opened, "pixels">, stored: Size): Promise<Pixels> {
  return (await copiesOf(opened, stored)).small;
}

/**
 * The measured copy and the middling one it is averaged down from: an editor keeps both, as a picture a person zooms in on is measured again on the
 * part the zoom shows, which the small copy is too coarse for (./plan.ts `zoomed`).
 */
export async function measuredOf(opened: Pick<Opened, "pixels">, stored: Size): Promise<{ small: Pixels; mid: Pixels }> {
  const { small, mid } = await copiesOf(opened, stored);
  return { small, mid };
}

/** The measured copy, and the small picture a background is listed by, both averaged down from one middling copy. */
async function copiesOf(opened: Pick<Opened, "pixels">, stored: Size): Promise<{ small: Pixels; thumb: Pixels; mid: Pixels }> {
  const mid = await opened.pixels(within(stored, MID_LONG));
  return { small: averaged(mid, within(stored, SMALL_LONG)), thumb: averaged(mid, within(stored, THUMB_LONG)), mid };
}

/**
 * The copy of a picture that is shown, made from the opened picture: softened by `blur`, then dithered by `dither`, once, here. Where it is, or null
 * when neither changes it by so much as a pixel (it is then shown as it was kept). The editor makes it again when a person changes either.
 */
export async function shownCopy(
  opened: Pick<Opened, "pixels" | "soft" | "softPixels" | "encode">,
  stored: Size,
  blur: number,
  dither = 0,
): Promise<string | null> {
  if (dither > 0) {
    const size = ditherSize(stored);
    const sigma = sigmaFor(size.width, size.height, blur);
    let px: { width: number; height: number; data: Uint8Array | Uint8ClampedArray };
    if (sigma > 0 && opened.softPixels) px = await opened.softPixels(size, sigma);
    else {
      px = await opened.pixels(size);
      soften8(px.data, px.width, px.height, blur);
    }
    dither8(px.data, px.width, px.height, dither);
    return opened.encode(px, true);
  }
  const soft = softSize(stored, blur);
  // a softening under a pixel of the largest copy there is: the picture is shown as it was kept
  if (radiusFor(soft.width, soft.height, blur) < 1) return null;
  if (opened.soft) return opened.soft(soft, sigmaFor(soft.width, soft.height, blur));
  const px = await opened.pixels(soft);
  return soften8(px.data, px.width, px.height, blur) ? opened.encode(px) : null;
}

export async function importPicture(opened: Opened | null): Promise<Imported> {
  if (opened === null) return { ok: false, why: "unreadable" };
  // what has been written so far: handed back if a later step fails, so nothing of the picture is left lying in the clear
  const written: string[] = [];
  try {
    const whole = { width: opened.width, height: opened.height };
    if (!(whole.width >= 1 && whole.height >= 1)) return { ok: false, why: "unreadable" };
    if (whole.width * whole.height > MOST_PIXELS) return { ok: false, why: "too-large" };
    const kept = await opened.keep(within(whole, STORED_LONG));
    const original = kept.uri;
    written.push(original);
    // the size it came out, not the one asked for: a phone that reported a turned picture's sides the other way round is put right here
    const stored = { width: kept.width, height: kept.height };
    if (!(stored.width >= 1 && stored.height >= 1)) return { ok: false, why: "unreadable" };
    const { small, thumb, mid } = await copiesOf(opened, stored);
    const p = plan(small, { mid });
    const uri = (await shownCopy(opened, stored, p.dark.blur)) ?? original;
    const surround = pngDataUri(softened(small, SURROUND_BLUR));
    return { ok: true, photo: recordOf({ uri, original, surround, stored, plan: p, thumb: pngDataUri(thumb) }), original };
  } catch (e) {
    // a file that says it is a picture and is not, a canvas the browser would not give, a phone out of memory: nothing changes
    if (typeof __DEV__ !== "undefined" && __DEV__) console.warn("[backdrop] not made into a background:", e);
    return { ok: false, why: "unreadable", ...(written.length > 0 ? { leftover: written } : {}) };
  } finally {
    opened.close();
  }
}
