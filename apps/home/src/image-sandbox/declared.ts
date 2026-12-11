// What a picture's own header says it is, read before any decoder sees the bytes: nothing here allocates by what the file says, and every walk is bounded by the
// bytes themselves, so a file can only lie its way to a refusal. The decoder's own limits sit behind this.
import { IMAGE_MEGAPIXELS_MAX, type ImageType, sniffType, webpSize } from "@sylo/loop/feed-image-check";

/** Why a picture was turned away. Codes only: nothing of the picture is in one. */
export type PictureRefusal = "type" | "unreadable" | "dims" | "scans";

export class PictureRefused extends Error {
  readonly code: PictureRefusal;

  constructor(code: PictureRefusal) {
    super(`refused: ${code}`);
    this.name = "PictureRefused";
    this.code = code;
  }
}

/** The most pixels any picture may say it holds. */
export const MAX_PIXELS = IMAGE_MEGAPIXELS_MAX * 1_000_000;
/** A progressive JPEG is walked whole for each scan, so a few bytes per scan buy a long stall: 22 KB with 2,000 scans took 16 s. Real ones have about ten. */
export const MAX_JPEG_SCANS = 100;

export interface Declared {
  readonly format: ImageType;
  readonly width: number;
  readonly height: number;
}

const be16 = (bytes: Uint8Array, at: number): number => ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
const be32 = (bytes: Uint8Array, at: number): number =>
  (bytes[at] ?? 0) * 2 ** 24 + ((bytes[at + 1] ?? 0) << 16) + ((bytes[at + 2] ?? 0) << 8) + (bytes[at + 3] ?? 0);
const le16 = (bytes: Uint8Array, at: number): number => (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
const label = (bytes: Uint8Array, at: number): string => String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);

type Size = { readonly width: number; readonly height: number };

function jpegSize(bytes: Uint8Array): Size | undefined {
  let at = 2;
  while (at + 9 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: be16(bytes, at + 5), width: be16(bytes, at + 7) };
    }
    if (marker === 0xda) {
      return undefined;
    }
    at += 2 + be16(bytes, at + 2);
  }
  return undefined;
}

function pngSize(bytes: Uint8Array): Size | undefined {
  return bytes.length >= 24 && label(bytes, 12) === "IHDR" ? { width: be32(bytes, 16), height: be32(bytes, 20) } : undefined;
}

// Past one of a GIF's extensions: its two bytes, then blocks that each say their length, up to an empty one.
function afterExtension(bytes: Uint8Array, start: number): number {
  let at = start + 2;
  for (let length = bytes[at] ?? 0; length !== 0 && at < bytes.length; length = bytes[at] ?? 0) {
    at += length + 1;
  }
  return at + 1;
}

// The screen, or the first frame if that's larger: a frame may say it is bigger than the screen it sits on, and a decoder allocates what it says. Only that frame is ever decoded.
function gifSize(bytes: Uint8Array): Size | undefined {
  if (bytes.length < 13) {
    return undefined;
  }
  const screen: Size = { width: le16(bytes, 6), height: le16(bytes, 8) };
  const flags = bytes[10] ?? 0;
  let at = 13 + ((flags & 0x80) === 0 ? 0 : 3 * 2 ** ((flags & 7) + 1));
  while (bytes[at] === 0x21) {
    at = afterExtension(bytes, at);
  }
  if (bytes[at] !== 0x2c) {
    return screen;
  }
  const frame = { width: le16(bytes, at + 5), height: le16(bytes, at + 7) };
  return frame.width * frame.height > screen.width * screen.height ? frame : screen;
}

interface Box {
  readonly start: number;
  readonly end: number;
}

function childBox(bytes: Uint8Array, within: Box, wanted: string): Box | undefined {
  let at = within.start;
  while (at + 8 <= within.end) {
    const size = be32(bytes, at);
    if (size < 8 || at + size > within.end) {
      return undefined;
    }
    if (label(bytes, at + 4) === wanted) {
      return { start: at + 8, end: at + size };
    }
    at += size;
  }
  return undefined;
}

// The largest `ispe` under meta/iprp/ipco, the most any item says it holds. Boxes are walked within their parents, so a box can't lie its way out of one.
function avifSize(bytes: Uint8Array): Size | undefined {
  const meta = childBox(bytes, { start: 0, end: bytes.length }, "meta");
  const iprp = meta === undefined ? undefined : childBox(bytes, { start: meta.start + 4, end: meta.end }, "iprp");
  const ipco = iprp === undefined ? undefined : childBox(bytes, iprp, "ipco");
  if (ipco === undefined) {
    return undefined;
  }
  let largest: Size | undefined;
  let at = ipco.start;
  while (at + 8 <= ipco.end) {
    const size = be32(bytes, at);
    if (size < 8 || at + size > ipco.end) {
      return undefined;
    }
    if (label(bytes, at + 4) === "ispe" && size >= 20) {
      const found = { width: be32(bytes, at + 12), height: be32(bytes, at + 16) };
      if (largest === undefined || found.width * found.height > largest.width * largest.height) {
        largest = found;
      }
    }
    at += size;
  }
  return largest;
}

function sizeOf(bytes: Uint8Array, format: ImageType): Size | undefined {
  switch (format) {
    case "image/jpeg":
      return jpegSize(bytes);
    case "image/png":
      return pngSize(bytes);
    case "image/webp":
      return webpSize(bytes);
    case "image/gif":
      return gifSize(bytes);
    case "image/avif":
      return avifSize(bytes);
    default:
      return undefined;
  }
}

/** The picture's type by its first bytes and its size by its header, or the refusal. Reads no pixels. */
export function declaredPicture(bytes: Uint8Array): Declared {
  const format = sniffType(bytes);
  if (format === undefined) {
    throw new PictureRefused("type");
  }
  const size = sizeOf(bytes, format);
  if (size === undefined || !(size.width > 0) || !(size.height > 0)) {
    throw new PictureRefused("unreadable");
  }
  return { format, width: size.width, height: size.height };
}

// FF is stuffed with a zero in a JPEG's entropy data, so FF DA is always a real marker.
function jpegScans(bytes: Uint8Array, most: number): number {
  let scans = 0;
  for (let at = bytes.indexOf(0xff); at !== -1 && at + 1 < bytes.length && scans <= most; at = bytes.indexOf(0xff, at + 1)) {
    if (bytes[at + 1] === 0xda) {
      scans += 1;
    }
  }
  return scans;
}

/** The checks a picture has to pass before a decoder may see it: what `declaredPicture` found, or the refusal. */
export function decodable(bytes: Uint8Array): Declared {
  const declared = declaredPicture(bytes);
  if (declared.width * declared.height > MAX_PIXELS) {
    throw new PictureRefused("dims");
  }
  if (declared.format === "image/jpeg" && jpegScans(bytes, MAX_JPEG_SCANS) > MAX_JPEG_SCANS) {
    throw new PictureRefused("scans");
  }
  return declared;
}
