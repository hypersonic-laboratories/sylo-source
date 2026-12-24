// A picture a person attaches, made into the one a Sylo keeps (client protocol, rule 553): pure code over bytes and an injected image engine, as the
// feed's pictures are. The bytes are hostile until the engine has decoded and re-encoded them outside the isolate that holds people's keys; only
// pixels come out, as a still WebP with every metadata chunk dropped (so no EXIF location survives), and a thumbnail from that.
//
// - Before anything decodes the bytes: a magic-byte sniff of jpeg, png, webp, avif or gif, nothing that opens as markup, 1 byte to the file limit.
// - After the engine measured it: a size in pixels, at most 40 megapixels, and a format the sniff agrees with.
// - Re-encoded to a still WebP of at most 1568 pixels and 512 KiB (once more at 1280 pixels and quality 70 if it is over), then a 256 pixel thumbnail.
import { BOX_MAX_PICTURE_BYTES } from "@sylo/protocol/box/ops";
import { ATTACH_LIMITS } from "@sylo/protocol/client/attachments";
import { THUMB_MAX_BYTES, THUMB_MAX_SIDE } from "@sylo/protocol/client/library-thumbs";
import { IMAGE_MEGAPIXELS_MAX, type ImageEngine, type ImageInfo, looksLikeMarkup, sniffType, stillWebp, webpSize } from "./feed-image-check.ts";

/** What one transform of the engine costs (Cloudflare Images bills a unique transformation at $0.50 per thousand). */
export const ATTACH_TRANSFORM_USD = 0.0005;

/** What one transform by `engine` is booked at: its own price, or Cloudflare Images' where it names none. */
export function transformCostOf(engine: Pick<ImageEngine, "transformUsd">): number {
  return engine.transformUsd ?? ATTACH_TRANSFORM_USD;
}

// Both sides are given, so the long edge is held whichever way the picture lies (the engine fits it inside the box and never scales up).
export const FIRST_KEPT = Object.freeze({ width: ATTACH_LIMITS.keptLongEdge, height: ATTACH_LIMITS.keptLongEdge, quality: 80 });
export const SECOND_KEPT = Object.freeze({ width: 1280, height: 1280, quality: 70 });
export const THUMB = Object.freeze({ width: ATTACH_LIMITS.thumbEdge, height: ATTACH_LIMITS.thumbEdge, quality: 70 });

export type AttachmentImageRefusal = "not_allowed_type" | "unreadable" | "too_big" | "budget" | "unavailable";

export type MadeAttachmentImage =
  | {
      readonly ok: true;
      readonly main: Uint8Array;
      readonly thumb: Uint8Array;
      readonly w: number;
      readonly h: number;
      /** How many billed transforms were made, each already counted through `charge`. */
      readonly transforms: number;
    }
  | { readonly ok: false; readonly code: AttachmentImageRefusal; readonly transforms: number };

export interface MakeOptions {
  /** Called before each billed transform: true to go ahead, having counted it against the day; false to stop, which refuses the picture as `budget`. */
  readonly charge: () => boolean;
  /** The most one engine call may take, in milliseconds. */
  readonly callMs?: number | undefined;
}

class EngineTimedOut extends Error {}

function within<T>(work: Promise<T>, callMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new EngineTimedOut()), callMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Whether the bytes may go to the engine at all: a picture type by its first bytes, not markup, within the file limit. */
export function checkAttachmentImage(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | "image/avif" | "image/gif" | undefined {
  if (bytes.length === 0 || bytes.length > ATTACH_LIMITS.perFileBytes || looksLikeMarkup(bytes)) {
    return undefined;
  }
  return sniffType(bytes);
}

function dimensionsHold(info: Pick<ImageInfo, "width" | "height">): boolean {
  const { width, height } = info;
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 && width * height <= IMAGE_MEGAPIXELS_MAX * 1_000_000;
}

type Transform = (
  input: Uint8Array,
  box: { readonly width: number; readonly height: number; readonly quality: number },
) => Promise<Uint8Array | "budget" | undefined>;

// The first encode, and the one redone when it is over the byte limit.
async function keptPicture(bytes: Uint8Array, transform: Transform): Promise<Uint8Array | "budget" | undefined> {
  const first = await transform(bytes, FIRST_KEPT);
  return first === undefined || first === "budget" || first.length <= ATTACH_LIMITS.keptBytes ? first : transform(bytes, SECOND_KEPT);
}

/** A picture's bytes to the picture and thumbnail that are kept, or the reason it was refused. Nothing here throws: an engine that fails refuses the picture. */
export async function makeAttachmentImage(bytes: Uint8Array, engine: ImageEngine, options: MakeOptions): Promise<MadeAttachmentImage> {
  const callMs = options.callMs ?? 15_000;
  const sniffed = checkAttachmentImage(bytes);
  if (sniffed === undefined) {
    return { ok: false, code: "not_allowed_type", transforms: 0 };
  }
  let transforms = 0;
  const transform = async (
    input: Uint8Array,
    box: { readonly width: number; readonly height: number; readonly quality: number },
  ): Promise<Uint8Array | "budget" | undefined> => {
    if (!options.charge()) {
      return "budget";
    }
    transforms += 1;
    try {
      const out = await within(engine.transform(input, box), callMs);
      return stillWebp(out);
    } catch {
      return undefined;
    }
  };
  try {
    const info = await within(engine.info(bytes), callMs);
    if (info.format !== sniffed || !dimensionsHold(info)) {
      return { ok: false, code: "unreadable", transforms };
    }
  } catch {
    return { ok: false, code: "unreadable", transforms };
  }
  const main = await keptPicture(bytes, transform);
  if (main === "budget") {
    return { ok: false, code: "budget", transforms };
  }
  if (main === undefined) {
    return { ok: false, code: "unreadable", transforms };
  }
  const size = webpSize(main);
  if (main.length > ATTACH_LIMITS.keptBytes || size === undefined || size.width > ATTACH_LIMITS.keptLongEdge || size.height > ATTACH_LIMITS.keptLongEdge) {
    return { ok: false, code: "too_big", transforms };
  }
  const thumb = await transform(main, THUMB);
  if (thumb === "budget") {
    return { ok: false, code: "budget", transforms };
  }
  if (thumb === undefined) {
    return { ok: false, code: "unreadable", transforms };
  }
  return { ok: true, main, thumb, w: size.width, h: size.height, transforms };
}

/** The most bytes a picture of a file shown to the model may be: the bound of a browser look's picture (150,000), so a file costs no more than a page. */
export const LOOK_BYTES = BOX_MAX_PICTURE_BYTES;
// A browser look's widest side; once more smaller and coarser when the first is over the bytes.
export const FIRST_LOOK = Object.freeze({ width: 1280, height: 1280, quality: 75 });
export const SECOND_LOOK = Object.freeze({ width: 1024, height: 1024, quality: 60 });

/** A song's cover as a file's thumbnail (client protocol, rule 1004): the whole side allowed, once more smaller and coarser when the first is over the bytes. */
export const FIRST_COVER = Object.freeze({ width: THUMB_MAX_SIDE, height: THUMB_MAX_SIDE, quality: 78 });
export const SECOND_COVER = Object.freeze({ width: 320, height: 320, quality: 65 });

export type MadeLookImage =
  | { readonly ok: true; readonly data: Uint8Array; readonly w: number; readonly h: number; readonly transforms: number }
  | { readonly ok: false; readonly code: Exclude<AttachmentImageRefusal, "unavailable">; readonly transforms: number };

/**
 * A picture file's bytes made into the one the model is shown (`sylo files look`): checked as an attachment's are (a picture type by its first bytes, never markup,
 * at most 40 megapixels as the engine measures it), then a still WebP of at most 1280 pixels and `LOOK_BYTES`, every metadata chunk dropped. At most two billed
 * transforms, each counted through `charge` first. Nothing here throws.
 */
export function makeLookImage(bytes: Uint8Array, engine: ImageEngine, options: MakeOptions): Promise<MadeLookImage> {
  return fitted(bytes, engine, options, [FIRST_LOOK, SECOND_LOOK], LOOK_BYTES);
}

/** The cover a song's tags hold made into a thumbnail's still WebP, checked and re-encoded as a look is: the picture came with the file, so its bytes are never kept as they are. */
export function makeCoverImage(bytes: Uint8Array, engine: ImageEngine, options: MakeOptions): Promise<MadeLookImage> {
  return fitted(bytes, engine, options, [FIRST_COVER, SECOND_COVER], THUMB_MAX_BYTES);
}

type Box = { readonly width: number; readonly height: number; readonly quality: number };

/** The first of `boxes` whose still WebP is within `maxBytes`. */
async function fitted(bytes: Uint8Array, engine: ImageEngine, options: MakeOptions, boxes: readonly Box[], maxBytes: number): Promise<MadeLookImage> {
  const callMs = options.callMs ?? 15_000;
  const sniffed = checkAttachmentImage(bytes);
  if (sniffed === undefined) {
    return { ok: false, code: "not_allowed_type", transforms: 0 };
  }
  const measured = await measuredAs(bytes, engine, sniffed, callMs);
  if (measured !== "ok") {
    return { ok: false, code: measured, transforms: 0 };
  }
  let transforms = 0;
  for (const box of boxes) {
    if (!options.charge()) {
      return { ok: false, code: "budget", transforms };
    }
    transforms += 1;
    const made = await lookEncoded(bytes, engine, box, callMs);
    if (made === undefined) {
      return { ok: false, code: "unreadable", transforms };
    }
    if (made.data.length <= maxBytes) {
      return { ok: true, ...made, transforms };
    }
  }
  return { ok: false, code: "too_big", transforms };
}

/** Whether the engine measures the bytes as the type their first bytes said (`unreadable` if not, or if it can't measure them), within the megapixels (`too_big` past them). */
async function measuredAs(bytes: Uint8Array, engine: ImageEngine, sniffed: string, callMs: number): Promise<"ok" | "unreadable" | "too_big"> {
  try {
    const info = await within(engine.info(bytes), callMs);
    if (info.format !== sniffed || !Number.isInteger(info.width) || !Number.isInteger(info.height) || info.width <= 0 || info.height <= 0) {
      return "unreadable";
    }
    return dimensionsHold(info) ? "ok" : "too_big";
  } catch {
    return "unreadable";
  }
}

/** One encode inside `box` as a still WebP with its size, or none when the engine failed or answered something that isn't one inside the box. */
async function lookEncoded(
  bytes: Uint8Array,
  engine: ImageEngine,
  box: Box,
  callMs: number,
): Promise<{ readonly data: Uint8Array; readonly w: number; readonly h: number } | undefined> {
  let made: Uint8Array | undefined;
  try {
    made = stillWebp(await within(engine.transform(bytes, box), callMs));
  } catch {
    return undefined;
  }
  const size = made === undefined ? undefined : webpSize(made);
  if (made === undefined || size === undefined || size.width > box.width || size.height > box.height) {
    return undefined;
  }
  return { data: made, w: size.width, h: size.height };
}
