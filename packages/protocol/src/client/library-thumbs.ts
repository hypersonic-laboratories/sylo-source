// The Library's stored thumbnails (the client protocol, rules 1002 to 1009): a small sealed picture, or a short text, kept with a file or a document on the
// server, made once for the whole account by a device that can render it and read by every device in batches. This file is what the frames and the server
// share: the reference an item carries, the limits, the four frames and the check a thumbnail passes before it is kept.
//
// A thumbnail is the person's content: it travels only in frames to the person's own connections and sealed in their store, never in a log line, an error
// report, a push notification or analytics. Logs hold counts and codes (rule 1009).
import * as z from "zod";
import { decodeUtf8 } from "../json.ts";

/** The minor that added stored thumbnails (rules 1002 to 1009). */
export const LIBRARY_THUMB_MINOR = 162;

/** The most bytes of one thumbnail, decoded (rule 1004). */
export const THUMB_MAX_BYTES = 49_152;
/** The longest side of an image thumbnail, in pixels (rule 1004). */
export const THUMB_MAX_SIDE = 512;
/** The most code points of a text thumbnail (rule 1004). */
export const MAX_THUMB_TEXT = 700;
/** The most items one `library_thumbs_get` names (rule 1005). */
export const MAX_THUMBS_GET = 24;
/** The newest renderer a device may name in a put: a thumbnail made at a higher `r` is `invalid`, so none can pin one no other device can replace (rule 1004). */
export const THUMB_RENDERER_NEWEST = 16;
/** How many `library_thumb_put` a connection may send in a minute (rule 1004). */
export const THUMB_PUTS_PER_MINUTE = 60;

/**
 * The renderer a picture's own small preview is stored as (rule 1010): the oldest, older than any a device has, so a device with the renderer draws a better
 * one from the picture and replaces it once for the account, as it replaces any stale thumbnail (rule 1002).
 */
export const ATTACH_PREVIEW_RENDERER = 1;

/** The longest video a thumbnail names a length for: a day, in milliseconds (change `drive_media`). */
export const THUMB_MAX_MS = 86_400_000;

/** What the item is: a file of the person's Files, or a document of the Library (rule 1003). */
export const libraryItemKinds = ["file", "document"] as const;
/** What a thumbnail is of: an image, or a head of the item's text (rule 1002). */
export const thumbKinds = ["image", "text"] as const;
/** What `data` is (rule 1003): the two image formats every platform decodes natively, and plain text. */
export const thumbMimes = ["image/jpeg", "image/webp", "text/plain"] as const;
export type ThumbMime = (typeof thumbMimes)[number];
/** Why a put was refused, in the order rule 1004 gives. */
export const thumbPutCodes = ["no_keys", "busy", "not_found", "stale", "invalid"] as const;
/** Why a read has no thumbnail (rule 1005): `none` is an absence, the others a refusal. */
export const thumbReadCodes = ["none", "no_keys", "busy"] as const;

const BASE64URL = /^[A-Za-z0-9_-]*$/;
// The same shapes as a file's id (files.ts `FILE_ID`) and a document's (artifacts.ts `ARTIFACT_ID`), which this file cannot import: both import it.
const FILE_ITEM = /^f[A-Za-z0-9_-]{21}$/;
const DOCUMENT_ITEM = /^[A-Za-z0-9_-]{22}$/;
const MAX_DATA_CHARACTERS = (THUMB_MAX_BYTES * 4) / 3;

/** An item of the Library by its kind and id (rule 1003). */
export const libraryItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("file"), id: z.string().regex(FILE_ITEM) }),
  z.strictObject({ kind: z.literal("document"), id: z.string().regex(DOCUMENT_ITEM) }),
]);
export type LibraryItem = z.infer<typeof libraryItemSchema>;

/** What a thumbnail was made of (rule 1002): a file's `sha256` text, or a document's `version` as decimal text. */
const thumbOf = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
const thumbRenderer = z.int().min(1).max(255);
const thumbMs = z.int().min(1).max(THUMB_MAX_MS);
const thumbData = z.string().min(1).max(MAX_DATA_CHARACTERS).regex(BASE64URL);
const requestId = z.string().min(1).max(64);

/** The reference a file or a document carries to its stored thumbnail (rule 1002). */
export const thumbRefSchema = z.strictObject({
  of: thumbOf,
  r: thumbRenderer,
  kind: z.enum(thumbKinds),
  size: z.int().min(1).max(THUMB_MAX_BYTES),
  // With the capability `drive_media`: the length of a video, as the device that made the thumbnail read it. Display data, never read by a command or the model.
  ms: thumbMs.exactOptional(),
});
export type ThumbRef = z.infer<typeof thumbRefSchema>;

/** A device puts the thumbnail of an item it has rendered (rules 1003 and 1004). Answered by one `library_thumb_result`. */
export const libraryThumbPutFrameSchema = z.strictObject({
  type: z.literal("library_thumb_put"),
  opId: requestId,
  item: libraryItemSchema,
  of: thumbOf,
  r: thumbRenderer,
  w: z.int().min(1).max(THUMB_MAX_SIDE),
  h: z.int().min(1).max(THUMB_MAX_SIDE),
  mime: z.enum(thumbMimes),
  data: thumbData,
  // With the capability `drive_media`: the length of a video in milliseconds (change `drive_media`).
  ms: thumbMs.exactOptional(),
});
/** A device asks for the thumbnails of up to 24 items (rule 1005). Answered by one `library_thumb` for each, in order. */
export const libraryThumbsGetFrameSchema = z.strictObject({
  type: z.literal("library_thumbs_get"),
  requestId,
  items: z
    .array(libraryItemSchema)
    .min(1)
    .max(MAX_THUMBS_GET)
    .refine((items) => new Set(items.map((item) => `${item.kind}:${item.id}`)).size === items.length, { message: "no item twice" }),
});
/** The answer to a put (rule 1004): `done`, or `refused` with the first code that applies. */
export const libraryThumbResultFrameSchema = z
  .strictObject({ type: z.literal("library_thumb_result"), opId: requestId, outcome: z.enum(["done", "refused"]), code: z.enum(thumbPutCodes).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });
/** The answer for one item of a `library_thumbs_get` (rule 1005): the thumbnail as stored, or a code and nothing else. */
export const libraryThumbFrameSchema = z
  .strictObject({
    type: z.literal("library_thumb"),
    requestId,
    item: libraryItemSchema,
    of: thumbOf.exactOptional(),
    r: thumbRenderer.exactOptional(),
    mime: z.enum(thumbMimes).exactOptional(),
    data: thumbData.exactOptional(),
    code: z.enum(thumbReadCodes).exactOptional(),
  })
  .refine(
    (thumb) => {
      const whole = thumb.of !== undefined && thumb.r !== undefined && thumb.mime !== undefined && thumb.data !== undefined;
      const none = thumb.of === undefined && thumb.r === undefined && thumb.mime === undefined && thumb.data === undefined;
      return thumb.code === undefined ? whole : none;
    },
    { message: "a thumbnail whole, or a code and nothing else" },
  );

export type LibraryThumbPutFrame = z.infer<typeof libraryThumbPutFrameSchema>;
export type LibraryThumbsGetFrame = z.infer<typeof libraryThumbsGetFrameSchema>;
export type LibraryThumbResultFrame = z.infer<typeof libraryThumbResultFrameSchema>;
export type LibraryThumbFrame = z.infer<typeof libraryThumbFrameSchema>;

/** The client's thumbnail frames and the server's, by type, which the codec and `typeMinors` register. */
export const LIBRARY_THUMB_CLIENT_TYPES = ["library_thumb_put", "library_thumbs_get"] as const;
export const LIBRARY_THUMB_SERVER_TYPES = ["library_thumb_result", "library_thumb"] as const;

// A control character but the line feed and the tab (rule 1004).
const TEXT_CONTROL = /(?![\t\n])\p{Cc}/u;

/**
 * The kind a thumbnail of this type is in a reference (rule 1002).
 */
export function thumbKindOf(mime: ThumbMime): ThumbRef["kind"] {
  return mime === "text/plain" ? "text" : "image";
}

function startsWith(bytes: Uint8Array, magic: readonly number[], at = 0): boolean {
  return magic.every((byte, index) => bytes[at + index] === byte);
}

/**
 * Why `bytes` are not a thumbnail of this type (rule 1004), or undefined when they are: 1 to 49152 bytes; an image is a JPEG (FF D8 FF) or a WebP (`RIFF`,
 * four bytes, `WEBP`) by its bytes, never by its name, with both sides 1 to 512; a text is well-formed UTF-8 of 1 to 700 code points with no control character
 * but the line feed and the tab. A PNG, a GIF, an SVG or a page is none of these, so none is ever kept.
 */
export function thumbBytesProblem(thumb: { readonly mime: ThumbMime; readonly bytes: Uint8Array; readonly w: number; readonly h: number }): string | undefined {
  const { mime, bytes } = thumb;
  if (bytes.length < 1 || bytes.length > THUMB_MAX_BYTES) {
    return "1 to 49152 bytes";
  }
  return mime === "text/plain" ? textProblem(bytes) : imageProblem(thumb);
}

function textProblem(bytes: Uint8Array): string | undefined {
  const text = decodeUtf8(bytes);
  if (text === undefined) {
    return "text is well-formed UTF-8";
  }
  const points = [...text].length;
  return points > MAX_THUMB_TEXT || TEXT_CONTROL.test(text) ? "at most 700 code points, no control character but the line feed and the tab" : undefined;
}

function imageProblem(thumb: { readonly mime: ThumbMime; readonly bytes: Uint8Array; readonly w: number; readonly h: number }): string | undefined {
  const { mime, bytes } = thumb;
  for (const side of [thumb.w, thumb.h]) {
    if (!Number.isInteger(side) || side < 1 || side > THUMB_MAX_SIDE) {
      return "each side 1 to 512 pixels";
    }
  }
  const jpeg = startsWith(bytes, [0xff, 0xd8, 0xff]);
  const webp = startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8);
  return (mime === "image/jpeg" && jpeg) || (mime === "image/webp" && webp) ? undefined : "the bytes are not the type's";
}
