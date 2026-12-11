// Feed pictures, the middle: what a fetched picture must be before it is kept, and what is done to its bytes on the way. Pure code over bytes and
// an injected image engine: it fetches nothing, logs nothing and holds no key, so it runs on Workers and Node alike. The edge supplies the
// engine (Cloudflare Images, or a fake) and does the fetching; this decides.
//
// - Before anything decodes the bytes (`checkFetched`): a 2xx answer, not cut short at the byte cap, a `Content-Type` of jpeg, png, webp, avif or
//   gif, a magic-byte sniff that agrees with it, nothing that is SVG, XML or HTML whatever its header says, from 2 KiB to 5 MiB.
// - After the engine measured it (`checkDimensions`): at least 400 x 200 pixels, a width over height between 0.4 and 3.0, at most 40 megapixels.
// - After it was re-encoded to WebP (`stillWebp`): every chunk but the picture's own is dropped by code, so no EXIF (GPS), XMP or colour profile
//   survives the encoder whatever it does, and an animation is refused: a picture is a still. The RIFF and VP8X headers are written again.
// - Over 160 KiB the picture is redone once, at 720 pixels and quality 70, and then refused (`processImage`).
// - The same picture twice in a post (`pictureKey`) keeps one.
//
// The re-encode is what kills a polyglot or a payload hidden in metadata: only pixels, and the chunks above, come out.

import { IMAGE_MAX_ASPECT, IMAGE_MIN_ASPECT, IMAGE_MIN_HEIGHT, IMAGE_MIN_WIDTH } from "./feed-media.ts";

/** Why a picture was left out, as the log names it: codes only, never an address. */
export type ImageRefusal = "type" | "size" | "dims" | "fetch" | "default" | "budget" | "redirect" | "transcode" | "store" | "duplicate" | "flat" | "off_story";

/** The kinds of picture the pipeline reads. Everything else, SVG and ICO and BMP and TIFF and HEIC included, is refused. */
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

const KiB = 1024;
/** The least and the most bytes of a fetched picture. */
export const IMAGE_BYTES_MIN = 2 * KiB;
export const IMAGE_BYTES_MAX = 5 * KiB * KiB;
/** The most pixels a source may hold: past it the decoder is a way to exhaust memory. */
export const IMAGE_MEGAPIXELS_MAX = 40;
/** The most bytes of the stored picture. */
export const OUTPUT_BYTES_MAX = 160 * KiB;
/** The first encode, and the one redone when it is too big. */
export const FIRST_ENCODE = Object.freeze({ width: 1080, quality: 78 });
export const SECOND_ENCODE = Object.freeze({ width: 720, quality: 70 });

/** What a guarded fetch gave back, as far as the checks need. */
export interface FetchedImage {
  readonly status: number;
  readonly contentType: string | undefined;
  readonly body: Uint8Array;
  /** The body was longer than the byte cap and `body` is only its start. */
  readonly truncated: boolean;
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  let text = "";
  for (let index = start; index < Math.min(end, bytes.length); index++) {
    text += String.fromCharCode(bytes[index] ?? 0);
  }
  return text;
}

/** The type of picture the first bytes show, if they show one this pipeline reads. */
export function sniffType(bytes: Uint8Array): ImageType | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") {
    return "image/webp";
  }
  if (ascii(bytes, 4, 12) === "ftypavif") {
    return "image/avif";
  }
  if (ascii(bytes, 0, 4) === "GIF8") {
    return "image/gif";
  }
  return undefined;
}

const MARKUP_TYPE = /(?:svg|xml|html)/iu;

/**
 * Whether the bytes are markup rather than a picture: after a byte-order mark and white space they open a tag, an XML declaration, a doctype or
 * a comment (a UTF-16 document is read as the markup it would be). An image that merely holds an XMP packet in its metadata starts with its own
 * magic bytes and is not this.
 */
export function looksLikeMarkup(bytes: Uint8Array): boolean {
  const first = bytes[0];
  const second = bytes[1];
  if ((first === 0xff && second === 0xfe) || (first === 0xfe && second === 0xff)) {
    let narrow = "";
    for (let index = first === 0xff ? 2 : 3; index < Math.min(bytes.length, 400); index += 2) {
      narrow += String.fromCharCode(bytes[index] ?? 0);
    }
    return narrow.trimStart().startsWith("<");
  }
  const start = first === 0xef && second === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  return ascii(bytes, start, start + 512)
    .trimStart()
    .startsWith("<");
}

function mediaType(header: string | undefined): string | undefined {
  const type = header?.split(";")[0]?.trim().toLowerCase();
  return type === undefined || type === "" ? undefined : type;
}

export type FetchedCheck = { readonly ok: true; readonly type: ImageType } | { readonly ok: false; readonly reason: ImageRefusal };

/**
 * Whether a fetched answer may go to the image engine: the checks that need no decoder. `fetch` is an answer that was not a success, `size`
 * a body cut at the cap or outside the limits, `type` anything that is not one of the five picture types by header and by its first bytes.
 */
export function checkFetched(fetched: FetchedImage): FetchedCheck {
  if (fetched.status < 200 || fetched.status > 299) {
    return { ok: false, reason: "fetch" };
  }
  if (fetched.truncated || fetched.body.length > IMAGE_BYTES_MAX || fetched.body.length < IMAGE_BYTES_MIN) {
    return { ok: false, reason: "size" };
  }
  const declared = mediaType(fetched.contentType);
  if (declared === undefined || MARKUP_TYPE.test(declared) || !IMAGE_TYPES.includes(declared as ImageType) || looksLikeMarkup(fetched.body)) {
    return { ok: false, reason: "type" };
  }
  const sniffed = sniffType(fetched.body);
  return sniffed !== undefined && sniffed === declared ? { ok: true, type: sniffed } : { ok: false, reason: "type" };
}

/** What the engine reports of a picture before it is changed. */
export interface ImageInfo {
  readonly format: string;
  readonly width: number;
  readonly height: number;
}

/** Whether a measured picture is big enough, shaped like a picture and not so big that decoding it is a risk. `dims` if not. */
export function checkDimensions(info: Pick<ImageInfo, "width" | "height">): ImageRefusal | undefined {
  const { width, height } = info;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return "dims";
  }
  if (width < IMAGE_MIN_WIDTH || height < IMAGE_MIN_HEIGHT) {
    return "dims";
  }
  const aspect = width / height;
  if (aspect < IMAGE_MIN_ASPECT || aspect > IMAGE_MAX_ASPECT || width * height > IMAGE_MEGAPIXELS_MAX * 1_000_000) {
    return "dims";
  }
  return undefined;
}

// ── The WebP container ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const KEPT_CHUNKS: ReadonlySet<string> = new Set(["VP8 ", "VP8L", "VP8X", "ALPH"]);
const ANIMATION_CHUNKS: ReadonlySet<string> = new Set(["ANIM", "ANMF"]);
const VP8X_ALPHA = 0x10;

function le32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16) | ((bytes[at + 3] ?? 0) << 24)) >>> 0;
}

interface Chunk {
  readonly fourcc: string;
  readonly data: Uint8Array;
}

// The chunks of a well-formed RIFF/WebP file in order, or undefined for anything that is not one: a bad size, a chunk that runs past the end.
function chunksOf(bytes: Uint8Array): Chunk[] | undefined {
  if (bytes.length < 20 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 12) !== "WEBP") {
    return undefined;
  }
  const end = 8 + le32(bytes, 4);
  if (end > bytes.length || end < 20) {
    return undefined;
  }
  const chunks: Chunk[] = [];
  let at = 12;
  while (at + 8 <= end) {
    const size = le32(bytes, at + 4);
    const start = at + 8;
    if (start + size > end) {
      return undefined;
    }
    chunks.push({ fourcc: ascii(bytes, at, at + 4), data: bytes.subarray(start, start + size) });
    at = start + size + (size & 1);
  }
  return chunks;
}

/** The fourcc of each chunk of a WebP file in order, or undefined if it is not a well-formed one. */
export function webpChunks(bytes: Uint8Array): string[] | undefined {
  return chunksOf(bytes)?.map((chunk) => chunk.fourcc);
}

function validImage(chunk: Chunk): boolean {
  const { data } = chunk;
  if (chunk.fourcc === "VP8 ") {
    return data.length >= 10 && data[3] === 0x9d && data[4] === 0x01 && data[5] === 0x2a;
  }
  return data.length >= 5 && data[0] === 0x2f;
}

interface Parts {
  /** The `VP8X` header, if the file has one. */
  readonly head: Chunk | undefined;
  readonly alpha: Chunk | undefined;
  /** The one `VP8 ` or `VP8L` chunk. */
  readonly image: Chunk;
}

// The picture's own chunks of a still file, or undefined when the file isn't one: not exactly one image, a header that isn't first or isn't 10
// bytes, an alpha plane with no header or on a lossless picture, a frame without its start code.
function partsOf(chunks: readonly Chunk[]): Parts | undefined {
  const kept = chunks.filter((chunk) => KEPT_CHUNKS.has(chunk.fourcc));
  const [head, ...moreHeads] = kept.filter((chunk) => chunk.fourcc === "VP8X");
  const [alpha, ...moreAlpha] = kept.filter((chunk) => chunk.fourcc === "ALPH");
  const [image, ...moreImages] = kept.filter((chunk) => chunk.fourcc === "VP8 " || chunk.fourcc === "VP8L");
  if (image === undefined || moreImages.length > 0 || moreHeads.length > 0 || moreAlpha.length > 0 || !validImage(image)) {
    return undefined;
  }
  if (head === undefined) {
    return alpha === undefined && chunks[0] === image ? { head, alpha, image } : undefined;
  }
  const lossyIfAlpha = alpha === undefined || image.fourcc === "VP8 ";
  return chunks[0] === head && head.data.length === 10 && lossyIfAlpha ? { head, alpha, image } : undefined;
}

// The `VP8X` header written again: only the alpha flag, and only if it is true of what remains.
function headerOf(head: Chunk, parts: Parts): Chunk {
  const alpha = parts.image.fourcc === "VP8 " ? parts.alpha !== undefined : ((head.data[0] ?? 0) & VP8X_ALPHA) !== 0;
  return { fourcc: "VP8X", data: Uint8Array.of(alpha ? VP8X_ALPHA : 0, 0, 0, 0, ...head.data.subarray(4, 10)) };
}

/**
 * The still WebP that is the picture of `bytes` and nothing else: only its `VP8 ` / `VP8L` image chunk, its `ALPH` chunk and its `VP8X` header
 * remain; `EXIF`, `XMP `, `ICCP` and every other chunk are dropped, and the `VP8X` flags are written again with only the alpha flag that
 * remains true. The RIFF size is written again and anything after the RIFF's end is dropped. Undefined for a file that is not a well-formed WebP,
 * is an animation (`ANIM`, `ANMF`) or does not hold exactly one image.
 */
export function stillWebp(bytes: Uint8Array): Uint8Array | undefined {
  const chunks = chunksOf(bytes);
  const parts = chunks === undefined || chunks.some((chunk) => ANIMATION_CHUNKS.has(chunk.fourcc)) ? undefined : partsOf(chunks);
  if (parts === undefined) {
    return undefined;
  }
  const body: Chunk[] = [...(parts.head === undefined ? [] : [headerOf(parts.head, parts)]), ...(parts.alpha === undefined ? [] : [parts.alpha]), parts.image];
  const size = 4 + body.reduce((total, chunk) => total + 8 + chunk.data.length + (chunk.data.length & 1), 0);
  const file = new Uint8Array(8 + size);
  file.set([0x52, 0x49, 0x46, 0x46, size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, (size >>> 24) & 0xff, 0x57, 0x45, 0x42, 0x50]);
  let at = 12;
  for (const { fourcc, data } of body) {
    file.set(
      [...fourcc].map((char) => char.charCodeAt(0)),
      at,
    );
    file.set([data.length & 0xff, (data.length >>> 8) & 0xff, (data.length >>> 16) & 0xff, (data.length >>> 24) & 0xff], at + 4);
    file.set(data, at + 8);
    at += 8 + data.length + (data.length & 1);
  }
  return file;
}

/** The pixel size a still WebP says it has (its `VP8X` canvas, else its image chunk's), or undefined for a file that does not say. */
export function webpSize(bytes: Uint8Array): { readonly width: number; readonly height: number } | undefined {
  const chunks = chunksOf(bytes);
  const head = chunks?.find((chunk) => chunk.fourcc === "VP8X");
  if (head !== undefined) {
    return head.data.length === 10 ? { width: 1 + le24(head.data, 4), height: 1 + le24(head.data, 7) } : undefined;
  }
  const image = chunks?.find((chunk) => chunk.fourcc === "VP8 " || chunk.fourcc === "VP8L");
  if (image === undefined || !validImage(image)) {
    return undefined;
  }
  if (image.fourcc === "VP8 ") {
    return { width: le16(image.data, 6) & 0x3fff, height: le16(image.data, 8) & 0x3fff };
  }
  const bits = le32(image.data, 1);
  return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
}

function le16(data: Uint8Array, at: number): number {
  return (data[at] ?? 0) | ((data[at + 1] ?? 0) << 8);
}

function le24(data: Uint8Array, at: number): number {
  return le16(data, at) | ((data[at + 2] ?? 0) << 16);
}

// ── The whole check ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the pipeline needs of an image engine: measuring (not billed) and re-encoding to WebP (billed). */
export interface ImageEngine {
  info(bytes: Uint8Array): Promise<ImageInfo>;
  /** A WebP of `bytes` no wider than `width` (and no taller than `height`, when given), still; may carry any chunks, which the caller strips. */
  transform(bytes: Uint8Array, options: { readonly width: number; readonly height?: number; readonly quality: number }): Promise<Uint8Array>;
  /**
   * The picture squeezed to `LOOKALIKE_SIDE` pixels square, as raw RGB (`LOOKALIKE_BYTES`): what two pictures are compared by. Billed like a transform.
   * An engine without it keeps every picture the other checks let through.
   */
  thumbnail?(bytes: Uint8Array): Promise<Uint8Array>;
  /** What one transform or thumbnail costs, in USD: absent, what Cloudflare Images bills (`ATTACH_TRANSFORM_USD`); 0 for an engine on the person's own computer. */
  readonly transformUsd?: number;
}

/** The side of the grey thumbnail two pictures are compared by, and the bytes of its RGB answer. */
export const LOOKALIKE_SIDE = 16;
export const LOOKALIKE_BYTES = LOOKALIKE_SIDE * LOOKALIKE_SIDE * 3;
/** Two thumbnails whose grey values differ by no more than this on average (of 255, once each is levelled to its own mean) are one photo. Two photos of one story differ by 25 or more. */
export const LOOKALIKE_MAX_DIFFERENCE = 8;
/** A thumbnail whose grey values stray from its mean by less than this on average is nearly flat (a chart or a screenshot on white): too little to tell two pictures by. */
export const LOOKALIKE_MIN_SPREAD = 16;

/** The grey values of a `LOOKALIKE_SIDE` square thumbnail's RGB bytes, each less the thumbnail's own mean; undefined for bytes of any other length. */
export function greyOf(rgb: Uint8Array): number[] | undefined {
  if (rgb.length !== LOOKALIKE_BYTES) {
    return undefined;
  }
  const grey: number[] = [];
  for (let at = 0; at < rgb.length; at += 3) {
    grey.push(0.299 * (rgb[at] ?? 0) + 0.587 * (rgb[at + 1] ?? 0) + 0.114 * (rgb[at + 2] ?? 0));
  }
  const mean = grey.reduce((sum, value) => sum + value, 0) / grey.length;
  return grey.map((value) => value - mean);
}

/** A thumbnail whose grey values stray from its mean by less than this on average is a logo, a chart or a plain card, not a photo of the story. */
export const FLAT_MAX_SPREAD = 12;

/** Whether a thumbnail (`greyOf`) is that flat: a lead picture of a news post is a photo or a drawing with something in it. */
export function isFlat(grey: readonly number[]): boolean {
  return grey.length > 0 && grey.reduce((sum, value) => sum + Math.abs(value), 0) / grey.length < FLAT_MAX_SPREAD;
}

/** Whether two thumbnails (`greyOf`) are one photo: the same picture under another size, crop of its edges, compression or address. */
export function lookAlike(one: readonly number[], other: readonly number[]): boolean {
  if (one.length !== other.length || one.length === 0) {
    return false;
  }
  const spread = (grey: readonly number[]): number => grey.reduce((sum, value) => sum + Math.abs(value), 0) / grey.length;
  if (spread(one) < LOOKALIKE_MIN_SPREAD || spread(other) < LOOKALIKE_MIN_SPREAD) {
    return false;
  }
  return one.reduce((sum, value, at) => sum + Math.abs(value - (other[at] ?? 0)), 0) / one.length <= LOOKALIKE_MAX_DIFFERENCE;
}

export type ProcessedImage =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly transforms: number }
  | { readonly ok: false; readonly reason: ImageRefusal; readonly transforms: number };

export interface ProcessOptions {
  /**
   * Called before each transform: true to go ahead, having counted it against the day's spend and picture cap; false to stop, which refuses
   * the picture as `budget`. Counted before the call, so a transform that fails or is refused afterwards has still been paid for.
   */
  readonly charge: () => boolean;
  /** The run's signal: an engine call still going when it aborts is let go, and the picture is refused as `transcode`. */
  readonly signal?: AbortSignal | undefined;
  /** The most one engine call may take, in milliseconds. Default `ENGINE_CALL_MS`. */
  readonly callMs?: number | undefined;
}

/** The most time one call to the image engine may take before the picture is let go. */
export const ENGINE_CALL_MS = 15_000;

class EngineTimedOut extends Error {}

// What `work` answers, or a failure when the time or the signal runs out first: a binding that never answers must never hold a run (and the
// posts it is about to write) for ever. The call itself is not cancelled (the binding takes no signal); its answer, if it comes, is dropped.
function within<T>(work: Promise<T>, options: ProcessOptions): Promise<T> {
  const { signal } = options;
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new EngineTimedOut());
      return;
    }
    const stop = () => reject(new EngineTimedOut());
    const timer = setTimeout(stop, options.callMs ?? ENGINE_CALL_MS);
    signal?.addEventListener("abort", stop, { once: true });
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    };
    work.then(
      (value) => {
        done();
        resolve(value);
      },
      (error: unknown) => {
        done();
        reject(error);
      },
    );
  });
}

/**
 * A fetched answer to a stored picture, or the reason it was refused. `transforms` is how many billed transforms were made, which the caller
 * has already counted through `charge`. Nothing here throws: an engine that fails refuses the picture as `transcode`.
 */
export async function processImage(fetched: FetchedImage, engine: ImageEngine, options: ProcessOptions): Promise<ProcessedImage> {
  const checked = checkFetched(fetched);
  if (!checked.ok) {
    return { ok: false, reason: checked.reason, transforms: 0 };
  }
  let transforms = 0;
  let info: ImageInfo;
  try {
    info = await within(engine.info(fetched.body), options);
  } catch (error) {
    // Bytes that look like a picture and that the engine can't read as one; or an engine that didn't answer in time.
    return { ok: false, reason: error instanceof EngineTimedOut ? "transcode" : "type", transforms };
  }
  if (info.format !== checked.type) {
    return { ok: false, reason: "type", transforms };
  }
  if (checkDimensions(info) !== undefined) {
    return { ok: false, reason: "dims", transforms };
  }
  try {
    for (const encode of [FIRST_ENCODE, SECOND_ENCODE]) {
      if (!options.charge()) {
        return { ok: false, reason: "budget", transforms };
      }
      transforms += 1;
      const still = stillWebp(await within(engine.transform(fetched.body, encode), options));
      if (still === undefined) {
        return { ok: false, reason: "transcode", transforms };
      }
      if (still.length <= OUTPUT_BYTES_MAX) {
        return { ok: true, bytes: still, transforms };
      }
    }
    return { ok: false, reason: "size", transforms };
  } catch {
    return { ok: false, reason: "transcode", transforms };
  }
}

/** The grey thumbnail of a picture by the engine, or undefined where it has none, fails, takes too long or answers something else. Never throws. */
export async function thumbnailOf(engine: ImageEngine, bytes: Uint8Array, options: Pick<ProcessOptions, "signal" | "callMs">): Promise<number[] | undefined> {
  if (engine.thumbnail === undefined) {
    return undefined;
  }
  try {
    return greyOf(await within(engine.thumbnail(bytes), { charge: () => true, ...options }));
  } catch {
    return undefined;
  }
}

/** The picture's identity inside a post: the SHA-256 of its stored bytes, in hex. */
export async function pictureKey(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
