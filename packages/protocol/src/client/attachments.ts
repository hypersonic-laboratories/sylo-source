// Chat attachments (the client protocol, rules 546 to 575): the limits, the shape of an attachment as a person's message names it, the frames' pieces
// and the checks the apps and your Sylo share. A picture or a file is the person's content: its name, its bytes and its words travel only in frames
// to the person's own connections and sealed in their store, never in a log line, an error report, diagnostics, a push notification or analytics.
// Logs hold counts, codes and sizes (rule 575).
import * as z from "zod";
import { decodeBase64url, encodeBase64url } from "../base64url.ts";
import { type Speech, speaks } from "./caps.ts";
import { fileId } from "./files.ts";

/** The minor that added attachments (rules 546 to 575): `attach_put`, `attach_result`, `attach_get` and `attach_body`, `attachments` on `send` and on a person's `message`. */
export const ATTACH_MINOR = 43;

/** The minor that let an attachment's reference name the Library file it was kept as (rule 1010): `file`, left out for an older connection. */
export const ATTACH_FILE_MINOR = 164;

/** What an attachment is to the apps: a picture, which is shown and read by the model as a picture, or a file, which is read as text (rule 547). */
export const attachKinds = ["image", "file"] as const;
export type AttachKind = (typeof attachKinds)[number];

/**
 * Every number a person's attachments are held to (rules 548 and 551), in one place so they can be moved together. A picture is fitted on the
 * device first (2048 pixels on its long edge, JPEG), so a limit here is a ceiling the apps stay under, not what they send.
 */
export const ATTACH_LIMITS = Object.freeze({
  /** The most one message carries, in the chat and in Remote (capability `attach_eight`); a connection that did not say it keeps `perMessageBeforeEight`. */
  perMessage: 8,
  /** What a message carried before capability `attach_eight`: the main chat's, and (`REMOTE_BEFORE_EIGHT`) Remote's. */
  perMessageBeforeEight: 6,
  perFileBytes: 100 * 1024 * 1024,
  perPersonBytes: 250 * 1024 * 1024,
  /** The uploads a person's Sylo takes in at once, across their connections, and the most bytes (the sum of their sizes) it holds for them (rules 550, 552). */
  atOnce: 4,
  atOnceBytes: 100 * 1024 * 1024,
  /** The long edge, in pixels, the device fits a picture to before it is sent. */
  deviceLongEdge: 2048,
  /** The long edge, in pixels, and the most bytes of the picture your Sylo keeps and the model reads. */
  keptLongEdge: 1568,
  keptBytes: 512 * 1024,
  /** The thumbnail's long edge, in pixels. */
  thumbEdge: 256,
});

/** The bytes one `attach_put` carries at most: 65536 are 87382 characters of base64url, well within a frame (rule 1). */
export const ATTACH_PART_BYTES = 65_536;
/** The most parts one attachment goes in: the largest file in whole parts (rule 549). */
export const MAX_ATTACH_PARTS = Math.ceil(ATTACH_LIMITS.perFileBytes / ATTACH_PART_BYTES);
/** The characters of one part's `data`. */
export const MAX_ATTACH_DATA = 87_382;
/** The longest name, in code points (rule 547). */
export const MAX_ATTACH_NAME = 120;
/** The most ids one `attach_get` names, and the most `attach_body` a connection is sent in a minute (rule 556). */
export const MAX_ATTACH_IDS = 8;
export const ATTACH_BODY_A_MINUTE = 120;
/** The most code points of a file's text an `attach_body` of `text` carries (rule 556). */
export const MAX_ATTACH_TEXT = 100_000;
/** The longest `attach_body` frame, in UTF-8 bytes (rule 556): a picture's 512 KiB in base64url, or 100000 code points of text, and the frame's other members. */
export const MAX_ATTACH_BODY_FRAME_BYTES = 1_048_576;
/** How long an upload that was begun may sit unfinished, and how long a finished one may wait for the message that names it, in milliseconds (rule 552). */
export const ATTACH_PART_IDLE_MS = 120_000;
export const ATTACH_UNSENT_MS = 24 * 60 * 60_000;

/** Why an upload was refused, in the order your Sylo checks (rule 550). A later minor may add to them. */
export const attachCodes = ["no_keys", "busy", "too_big", "not_allowed_type", "unreadable", "quota", "day_limit", "unavailable", "refused"] as const;
export type AttachCode = (typeof attachCodes)[number];
/** What an `attach_result` says: a part was taken, the attachment is kept, or it was refused (rule 550). */
export const attachOutcomes = ["part", "done", "refused"] as const;
/** What a device asks of one attachment (rule 556): a picture's thumbnail or its kept picture, or the words a file was read as. */
export const attachViews = ["thumb", "full", "text"] as const;
export type AttachView = (typeof attachViews)[number];

const CONTROL = /\p{Cc}/u;
// What hides or reorders text, or breaks its line, other than the two joiners that scripts and emoji are written with.
const HIDDEN = /(?![\u200C\u200D])\p{Cf}|\p{Zl}|\p{Zp}/u;
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/iu;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const ATTACH_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** An attachment's id: made by the device that uploads it, as a message's is (rule 547). */
export const attachId = z.string().regex(ATTACH_ID);

/** A name as the person sees it: one line, 1 to 120 code points, no control or hidden character, nothing at either end (rule 547). */
export const attachName = z
  .string()
  .min(1)
  .max(MAX_ATTACH_NAME * 2)
  .refine((name) => name.isWellFormed() && [...name].length <= MAX_ATTACH_NAME, "1 to 120 code points, well formed")
  .refine((name) => !CONTROL.test(name) && !HIDDEN.test(name) && name.trim() === name, "one line with no white space at either end");

/** A media type as a device claims it (rule 549): a hint only, since your Sylo goes by the bytes. */
export const attachMime = z.string().max(130).regex(MEDIA_TYPE);

const pixels = z.int().min(1).max(16_384);

/**
 * An attachment as a person's `message` names it (rule 547): its id, whether it is a picture or a file, its name, the type your Sylo found by the
 * bytes, the size of what was sent, a picture's size in pixels as it is kept, and a file's pages when it has them. `w` and `h` come together and
 * only with a picture. From 164 it may name the Library file the attachment was kept as (`file`, rule 1010).
 */
export const attachmentRefSchema = z
  .strictObject({
    id: attachId,
    kind: z.enum(attachKinds),
    name: attachName,
    mime: attachMime,
    size: z.int().min(1).max(ATTACH_LIMITS.perFileBytes),
    w: pixels.exactOptional(),
    h: pixels.exactOptional(),
    pages: z.int().min(1).max(100_000).exactOptional(),
    // From minor 164: the id of the Library file the attachment was kept as when the message was sent (rule 1010), left out for an older connection.
    file: fileId.exactOptional(),
  })
  .refine((each) => (each.w === undefined) === (each.h === undefined) && (each.w === undefined || each.kind === "image"), {
    message: "a picture's width and height together, and no other kind's",
  })
  .refine((each) => each.pages === undefined || each.kind === "file", { message: "pages belong to a file" });
export type AttachmentRef = z.infer<typeof attachmentRefSchema>;

/** The most one Remote message carried before capability `attach_eight` (rules 551 and 844). */
export const REMOTE_BEFORE_EIGHT = 4;

/**
 * The most attachments one message carries on a connection: `ATTACH_LIMITS.perMessage` where it said `attach_eight` in its `hello` and the `welcome` settled it,
 * else what it always was, 6 in the chat and 4 in Remote (`remote`). The one place the number is chosen, so the codec, the session and the apps agree.
 */
export function attachMax(speech: Speech | number, remote = false): number {
  if (speaks(speech, "attach_eight")) {
    return ATTACH_LIMITS.perMessage;
  }
  return remote ? REMOTE_BEFORE_EIGHT : ATTACH_LIMITS.perMessageBeforeEight;
}

/** The attachments a person's `message` carries: 1 to 8, none twice (rule 547); a connection without `attach_eight` is sent at most 6 (`withoutAttachEight`). */
export const messageAttachmentsSchema = z
  .array(attachmentRefSchema)
  .min(1)
  .max(ATTACH_LIMITS.perMessage)
  .refine((refs) => new Set(refs.map((each) => each.id)).size === refs.length, "none twice");

/** The ids a `send` names (rule 548): 1 to 8, none twice; more than 6 only from a connection that said `attach_eight` (`CAP_CLIENT_CHECKS`). */
export const sendAttachmentsSchema = z
  .array(attachId)
  .min(1)
  .max(ATTACH_LIMITS.perMessage)
  .refine((ids) => new Set(ids).size === ids.length, "none twice");

/** The bytes of one attachment as `attach_put` carries them: base64url, 1 to 87382 characters. */
export const attachData = z.string().min(1).max(MAX_ATTACH_DATA).regex(BASE64URL);

/** How many parts `total` bytes go in. */
export function attachParts(total: number): number {
  return Math.ceil(total / ATTACH_PART_BYTES);
}

/** The bytes the part numbered `part` of `parts` holds, for a whole of `total` bytes. */
export function attachPartSize(total: number, part: number, parts: number): number {
  return part < parts ? ATTACH_PART_BYTES : total - (parts - 1) * ATTACH_PART_BYTES;
}

/** Whether `part`, `parts` and `total` describe one attachment's cut: the parts are the whole in parts of `ATTACH_PART_BYTES`, the last one the rest. */
export function attachCutHolds(cut: { readonly total: number; readonly part: number; readonly parts: number }): boolean {
  return cut.part >= 1 && cut.part <= cut.parts && cut.parts === attachParts(cut.total);
}

/** The parts of `bytes` as `attach_put` carries them, in order; undefined when they are empty or longer than an attachment may be. */
export function cutAttachment(bytes: Uint8Array): string[] | undefined {
  if (bytes.length === 0 || bytes.length > ATTACH_LIMITS.perFileBytes) {
    return undefined;
  }
  const parts: string[] = [];
  for (let at = 0; at < bytes.length; at += ATTACH_PART_BYTES) {
    parts.push(encodeBase64url(bytes.subarray(at, at + ATTACH_PART_BYTES)));
  }
  return parts;
}

/** The bytes of a part's `data`, or undefined for text that is not one text base64url writes. */
export function partBytes(data: string): Uint8Array | undefined {
  return decodeBase64url(data);
}

/** The text a connection of a minor below `ATTACH_MINOR` is shown for a message of only attachments (rule 558): fixed words. */
export function attachmentsLine(refs: readonly Pick<AttachmentRef, "kind">[]): string {
  if (refs.length === 1) {
    return refs[0]?.kind === "image" ? "Sent a photo" : "Sent a file";
  }
  return refs.every((each) => each.kind === "image") ? `Sent ${refs.length} photos` : `Sent ${refs.length} files`;
}

/** The kind a type your Sylo found makes: a picture for a still image type, else a file. */
export function kindOfMime(mime: string): AttachKind {
  return mime.startsWith("image/") ? "image" : "file";
}
