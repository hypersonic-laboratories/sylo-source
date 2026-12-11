/**
 * How big a picture says it is, read from its header before anything decodes it. A PNG, GIF or WebP well under the byte caps can declare tens of
 * thousands of pixels a side, which is gigabytes once a decoder lays it out; the Library decodes a received file with no click when its tile scrolls into
 * view, so the size is decided here from the first bytes and a picture over the cap is never handed to a decoder (not by the thumbnailer, not by the tile
 * drawing it plain).
 *
 *   imageSize(bytes)        // { width, height } read from the header of a PNG, JPEG, GIF, WebP, BMP or AVIF, or undefined when it does not say
 *   withinPixelCap(size)    // whether a size is one the thumbnailer decodes: at most THUMB_MAX_SIDE a side and THUMB_MAX_PIXELS in all
 *   svgSize(text)           // the size an SVG's root element declares in pixels (units converted), 0 for a side it does not declare
 *
 * The same reading is written again in plain script for the host, which meets pictures inside a page's markup (./host.ts `THUMB_PIXELS`); a test holds
 * the two to the same answers.
 */

/** The longest side, and the most pixels, a picture may declare to be decoded. 8192 x 4880 is the largest 40 MP frame; a 12 MP phone photo is far inside. */
export const THUMB_MAX_SIDE = 8192;
export const THUMB_MAX_PIXELS = 40_000_000;

export type Size = { readonly width: number; readonly height: number };

export function withinPixelCap(size: Size | undefined): size is Size {
  return (
    size !== undefined &&
    size.width > 0 &&
    size.height > 0 &&
    size.width <= THUMB_MAX_SIDE &&
    size.height <= THUMB_MAX_SIDE &&
    size.width * size.height <= THUMB_MAX_PIXELS
  );
}

const u16le = (b: Uint8Array, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, i: number) => u16le(b, i) | ((b[i + 2] ?? 0) << 16);
const u16be = (b: Uint8Array, i: number) => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u32be = (b: Uint8Array, i: number) => (u16be(b, i) * 65536 + u16be(b, i + 2)) >>> 0;
const u32le = (b: Uint8Array, i: number) => (u16le(b, i) + u16le(b, i + 2) * 65536) >>> 0;
const tag = (b: Uint8Array, i: number, text: string) => [...text].every((c, k) => b[i + k] === c.charCodeAt(0));

function png(b: Uint8Array): Size | undefined {
  return tag(b, 12, "IHDR") ? { width: u32be(b, 16), height: u32be(b, 20) } : undefined;
}

function gif(b: Uint8Array): Size | undefined {
  return tag(b, 0, "GIF8") ? { width: u16le(b, 6), height: u16le(b, 8) } : undefined;
}

function jpeg(b: Uint8Array): Size | undefined {
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return undefined;
    const marker = b[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // start of frame (baseline, extended, progressive, lossless; not DHT 0xc4, JPG 0xc8, DAC 0xcc)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: u16be(b, at + 7), height: u16be(b, at + 5) };
    }
    // markers with no length
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    at += 2 + u16be(b, at + 2);
  }
  return undefined;
}

function webp(b: Uint8Array): Size | undefined {
  if (!tag(b, 8, "WEBP")) return undefined;
  if (tag(b, 12, "VP8X")) return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  if (tag(b, 12, "VP8L")) {
    if (b[20] !== 0x2f) return undefined;
    const bits = u32le(b, 21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  // lossy: three start-code bytes after the frame tag, then 14-bit sizes
  if (tag(b, 12, "VP8 ") && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  return undefined;
}

function bmp(b: Uint8Array): Size | undefined {
  const header = u32le(b, 14);
  if (header === 12) return { width: u16le(b, 18), height: u16le(b, 20) };
  if (header < 40) return undefined;
  const height = u32le(b, 22) | 0;
  return { width: u32le(b, 18) | 0, height: Math.abs(height) };
}

function avif(b: Uint8Array): Size | undefined {
  // the image's spatial extents property: `ispe`, a version and flags word, then width and height
  const end = Math.min(b.length - 12, 65536);
  for (let at = 8; at < end; at += 1) {
    if (tag(b, at, "ispe")) return { width: u32be(b, at + 8), height: u32be(b, at + 12) };
  }
  return undefined;
}

export function imageSize(bytes: Uint8Array): Size | undefined {
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50) return png(b);
  if (b[0] === 0xff && b[1] === 0xd8) return jpeg(b);
  if (b[0] === 0x47 && b[1] === 0x49) return gif(b);
  if (b[0] === 0x52 && b[1] === 0x49) return webp(b);
  if (b[0] === 0x42 && b[1] === 0x4d) return bmp(b);
  if (tag(b, 4, "ftyp")) return avif(b);
  return undefined;
}

const UNIT_PX: Readonly<Record<string, number>> = {
  "": 1,
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
  em: 16,
  rem: 16,
  ex: 8,
};

/** One declared length in pixels; 0 when there is none, or it is a percentage or a word (the drawing takes the size it is given). */
function lengthPx(value: string | undefined): number {
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/iu.exec(value ?? "");
  const unit = m?.[2]?.toLowerCase();
  if (m === null || unit === undefined || unit === "%" || UNIT_PX[unit] === undefined) return 0;
  return Math.abs(Number(m[1])) * (UNIT_PX[unit] ?? 1);
}

/**
 * The size, in pixels, an SVG's root element declares by `width` and `height`, 0 for a side it does not (a percentage, a word, nothing: the drawing takes
 * the size it is given). Its `viewBox` is a coordinate system, not a size, and decides nothing here.
 */
export function svgSize(text: string): Size {
  const root = /<svg\b([^>]*)>/iu.exec(text)?.[1] ?? "";
  const read = (name: string) => {
    const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "iu").exec(root);
    return m === null ? undefined : (m[1] ?? m[2]);
  };
  return { width: lengthPx(read("width")), height: lengthPx(read("height")) };
}

/** Whether an SVG's declared size is one the thumbnailer draws: a side it does not declare is the drawing's to size, so only a side over the cap refuses it. */
export function svgWithinCap(text: string): boolean {
  const { width, height } = svgSize(text);
  return width <= THUMB_MAX_SIDE && height <= THUMB_MAX_SIDE && width * height <= THUMB_MAX_PIXELS;
}
