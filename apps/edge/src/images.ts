// The image engine of the feed's pictures: Cloudflare's Images binding behind the small contract the pipeline needs (`ImageEngine`), and a fake
// that is deterministic, for tests and for `wrangler dev` where the binding isn't wired. No binding means no pictures, never an error.
//
// The binding measures a picture (`info`, not billed) and re-encodes it (`transform`, billed per unique transformation). Hostile bytes are
// decoded there, outside the isolate that holds people's keys. Two things the binding does not promise are held here instead:
//   - Transformations may be switched off on the Worker's zone, and then the binding hands back the original bytes. An answer that is not a WebP
//     (by its magic bytes and its content type), or is the very bytes that went in, is refused (`ImagesUnavailable`).
//   - It names no switch for metadata. Whatever chunks it writes, the pipeline strips all but the picture's own (`stillWebp`), so this adapter
//     returns the encoder's output as it is.
import { type ImageEngine, type ImageInfo, LOOKALIKE_BYTES, LOOKALIKE_SIDE } from "@sylo/loop/feed-image-check";

/** The binding is missing, or answered something that is not a transformed picture. Its message holds nothing of the picture. */
export class ImagesUnavailable extends Error {
  constructor(why: "unavailable" | "untransformed" | "unreadable") {
    super(`images: ${why}`);
    this.name = "ImagesUnavailable";
  }
}

function stream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new Blob([bytes.slice()]).stream();
}

function isWebp(bytes: Uint8Array): boolean {
  const at = (index: number): number => bytes[index] ?? 0;
  return (
    bytes.length > 12 &&
    at(0) === 0x52 &&
    at(1) === 0x49 &&
    at(2) === 0x46 &&
    at(3) === 0x46 &&
    at(8) === 0x57 &&
    at(9) === 0x45 &&
    at(10) === 0x42 &&
    at(11) === 0x50
  );
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

// What a transform answered, or an error if it is not a transformed picture: a zone with transformations off answers the bytes it was given.
function checkedAnswer(out: Uint8Array, input: Uint8Array, contentType: string): Uint8Array {
  if (contentType !== "image/webp" || !isWebp(out) || same(out, input)) {
    throw new ImagesUnavailable("untransformed");
  }
  return out;
}

/** The engine over the Images binding. */
export function cloudflareImages(binding: ImagesBinding): ImageEngine {
  return {
    async info(bytes): Promise<ImageInfo> {
      const found = await binding.info(stream(bytes));
      if (!("width" in found)) {
        // An SVG: the one answer the binding gives with no size.
        return { format: found.format, width: 0, height: 0 };
      }
      return { format: found.format, width: found.width, height: found.height };
    },
    async transform(bytes, options): Promise<Uint8Array> {
      const result = await binding
        .input(stream(bytes))
        .transform({ width: options.width, ...(options.height === undefined ? {} : { height: options.height }), fit: "scale-down" })
        .output({ format: "image/webp", quality: options.quality, anim: false });
      return checkedAnswer(new Uint8Array(await new Response(result.image()).arrayBuffer()), bytes, result.contentType());
    },
    async thumbnail(bytes): Promise<Uint8Array> {
      const result = await binding.input(stream(bytes)).transform({ width: LOOKALIKE_SIDE, height: LOOKALIKE_SIDE, fit: "squeeze" }).output({ format: "rgb" });
      const rgb = new Uint8Array(await new Response(result.image()).arrayBuffer());
      if (rgb.length !== LOOKALIKE_BYTES) {
        throw new ImagesUnavailable("unreadable");
      }
      return rgb;
    },
  };
}

/** The engine for an environment: the binding's, or none, in which case the feed writes its posts without pictures. */
export function imagesFromEnv(env: { readonly IMAGES?: ImagesBinding | undefined }): ImageEngine | undefined {
  return env.IMAGES === undefined ? undefined : cloudflareImages(env.IMAGES);
}

// ── The fake ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface FakeImagesOptions {
  /** The bytes of the payload an encode makes, from the width and quality asked for. Default: a few KiB. */
  readonly payload?: (width: number, quality: number) => number;
  /** Answer the input unchanged, as a zone with transformations off does. */
  readonly passthrough?: boolean;
  /** Fail the transform. */
  readonly failTransform?: boolean;
  /** Fail measuring, as the binding does for bytes that are not a picture. */
  readonly failInfo?: boolean;
  /** Report this size instead of the picture's own. */
  readonly size?: { readonly width: number; readonly height: number };
  /** Write the answer as an animation (an `ANIM` chunk). */
  readonly animated?: boolean;
  /** The RGB thumbnail a picture's bytes make. Default: bytes that stand for the picture's own digest, so the same bytes look alike and others do not. */
  readonly thumbnail?: (bytes: Uint8Array) => Uint8Array;
  /** Fail the thumbnail. */
  readonly failThumbnail?: boolean;
}

/** What the fake did, for a test to read. */
export interface FakeImages extends ImageEngine {
  readonly infos: number[];
  readonly transforms: { readonly bytes: number; readonly width: number; readonly quality: number }[];
  readonly thumbnails: number[];
}

function be16(bytes: Uint8Array, at: number): number {
  return ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
}

function le16(bytes: Uint8Array, at: number): number {
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
}

function be32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] ?? 0) * 2 ** 24 + ((bytes[at + 1] ?? 0) << 16) + ((bytes[at + 2] ?? 0) << 8) + (bytes[at + 3] ?? 0)) >>> 0;
}

// The size a JPEG declares, in the first start-of-frame marker.
function jpegSize(bytes: Uint8Array): ImageInfo | undefined {
  let at = 2;
  while (at + 9 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { format: "image/jpeg", height: be16(bytes, at + 5), width: be16(bytes, at + 7) };
    }
    at += 2 + be16(bytes, at + 2);
  }
  return undefined;
}

// The size a JPEG, PNG or GIF declares; the fake reads no more than that.
function declared(bytes: Uint8Array): ImageInfo | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return jpegSize(bytes);
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes.length >= 24) {
    return { format: "image/png", width: be32(bytes, 16), height: be32(bytes, 20) };
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes.length >= 10) {
    return { format: "image/gif", width: le16(bytes, 6), height: le16(bytes, 8) };
  }
  return undefined;
}

/** A segment of a JPEG, ahead of its pixels, that holds metadata (EXIF and XMP in APP1, a profile in APP2), for the fake to carry across as an encoder might. */
function jpegMetadata(bytes: Uint8Array): { readonly exif?: Uint8Array; readonly xmp?: Uint8Array; readonly icc?: Uint8Array } {
  const found: { exif?: Uint8Array; xmp?: Uint8Array; icc?: Uint8Array } = {};
  let at = 2;
  while (bytes[at] === 0xff && at + 4 < bytes.length) {
    const marker = bytes[at + 1] ?? 0;
    const length = be16(bytes, at + 2);
    const body = bytes.subarray(at + 4, at + 2 + length);
    const label = String.fromCharCode(...body.subarray(0, 5));
    if (marker === 0xe1 && label === "Exif\0") {
      found.exif = body.slice(6);
    } else if (marker === 0xe1 && label.startsWith("http")) {
      found.xmp = body;
    } else if (marker === 0xe2) {
      found.icc = body;
    }
    if (marker === 0xda) {
      break;
    }
    at += 2 + length;
  }
  return found;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function chunk(fourcc: string, data: Uint8Array): Uint8Array {
  const head = Uint8Array.of(
    ...[...fourcc].map((char) => char.charCodeAt(0)),
    data.length & 0xff,
    (data.length >>> 8) & 0xff,
    (data.length >>> 16) & 0xff,
    data.length >>> 24,
  );
  return concat([head, data, new Uint8Array(data.length & 1)]);
}

async function digest(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
}

// The WebP the fake answers: a VP8X header, the metadata the input carried, and a key frame of the digest's bytes.
async function fakeWebp(
  bytes: Uint8Array,
  { width, height, quality }: { readonly width: number; readonly height?: number | undefined; readonly quality: number },
  options: FakeImagesOptions,
): Promise<Uint8Array> {
  const source = options.size ?? declared(bytes) ?? { width, height: width };
  // Scaled down to fit the box, never up, as the binding's `scale-down` does.
  const scale = Math.min(1, width / Math.max(1, source.width), height === undefined ? 1 : height / Math.max(1, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const seed = await digest(bytes);
  const body = new Uint8Array(Math.max(16, options.payload?.(width, quality) ?? 2000 + (seed[0] ?? 0) * 8));
  for (let index = 0; index < body.length; index++) {
    body[index] = seed[index % seed.length] ?? 0;
  }
  // A lossy key frame: the frame tag, the start code, the size, then the "picture".
  const frame = concat([Uint8Array.of(0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, w & 0xff, (w >>> 8) & 0x3f, h & 0xff, (h >>> 8) & 0x3f), body]);
  const meta = jpegMetadata(bytes);
  const animated = options.animated === true;
  const flags = (meta.icc ? 0x20 : 0) | (meta.exif ? 0x08 : 0) | (meta.xmp ? 0x04 : 0) | (animated ? 0x02 : 0);
  const canvas = Uint8Array.of(flags, 0, 0, 0, (w - 1) & 0xff, ((w - 1) >>> 8) & 0xff, (w - 1) >>> 16, (h - 1) & 0xff, ((h - 1) >>> 8) & 0xff, (h - 1) >>> 16);
  const none = new Uint8Array(0);
  const inner = concat([
    chunk("VP8X", canvas),
    meta.icc ? chunk("ICCP", meta.icc) : none,
    animated ? chunk("ANIM", new Uint8Array(6)) : none,
    chunk("VP8 ", frame),
    meta.exif ? chunk("EXIF", meta.exif) : none,
    meta.xmp ? chunk("XMP ", meta.xmp) : none,
  ]);
  const size = 4 + inner.length;
  return concat([Uint8Array.of(0x52, 0x49, 0x46, 0x46, size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, size >>> 24, 0x57, 0x45, 0x42, 0x50), inner]);
}

/**
 * A deterministic engine that reads a JPEG, PNG or GIF's declared size and answers a WebP built from the input's SHA-256, so the same picture
 * gives the same bytes and another gives others. Like a careless encoder, it carries the input's EXIF, XMP and colour profile into the WebP
 * as `EXIF`, `XMP ` and `ICCP` chunks (and a `VP8X` header that says so), which is what the pipeline's chunk filter is for.
 */
export function fakeImages(options: FakeImagesOptions = {}): FakeImages {
  const infos: number[] = [];
  const transforms: { bytes: number; width: number; quality: number }[] = [];
  const thumbnails: number[] = [];
  return {
    infos,
    transforms,
    thumbnails,
    async info(bytes): Promise<ImageInfo> {
      infos.push(bytes.length);
      const found = options.failInfo === true ? undefined : declared(bytes);
      if (found === undefined) {
        throw new ImagesUnavailable("unreadable");
      }
      return options.size === undefined ? found : { format: found.format, ...options.size };
    },
    async transform(bytes, { width, height, quality }): Promise<Uint8Array> {
      transforms.push({ bytes: bytes.length, width, quality });
      if (options.failTransform === true) {
        throw new ImagesUnavailable("unavailable");
      }
      if (options.passthrough === true) {
        return checkedAnswer(bytes, bytes, "image/jpeg");
      }
      return checkedAnswer(await fakeWebp(bytes, { width, height, quality }, options), bytes, "image/webp");
    },
    async thumbnail(bytes): Promise<Uint8Array> {
      thumbnails.push(bytes.length);
      if (options.failThumbnail === true) {
        throw new ImagesUnavailable("unavailable");
      }
      if (options.thumbnail !== undefined) {
        return options.thumbnail(bytes);
      }
      const seed = await digest(bytes);
      return Uint8Array.from({ length: LOOKALIKE_BYTES }, (_, at) => ((seed[at % seed.length] ?? 0) + Math.floor(at / seed.length) * 37) % 256);
    },
  };
}
