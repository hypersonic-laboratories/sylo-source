// Stills of the person's browser tasks (the client protocol, rules 867 to 872): a small picture of each cloud browser task's page for the
// Computers tab, the task list and a task's detail, sealed in the person's own Sylo under their keys, so any of their devices that holds the
// key shows it and our servers read none of it.
import * as z from "zod";

import { JOURNAL_RETENTION_DAYS } from "./journal.ts";

/**
 * The minor that added the stills (rules 867 to 872): `thumbs` and `thumb`. The highest, so `PROTOCOL_MINOR` and the server's follow it. This
 * number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const THUMB_MINOR = 90;

/**
 * The minor that added a task's last page at near full size (rules 890 to 892): `still_get`, `still` and `still_none`. The highest, so
 * `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const STILL_MINOR = 95;

/** The most bytes a sealed still holds (rule 869): a picture of at most 12288 bytes and the envelope around it. */
export const MAX_THUMB_SEALED_BYTES = 16_384;
/** The same limit as base64url text, which the frame carries. */
export const MAX_THUMB_SEALED_TEXT = Math.ceil((MAX_THUMB_SEALED_BYTES * 4) / 3);
/** The widest and tallest a still's picture is, in pixels (rule 869). */
export const MAX_THUMB_WIDTH = 256;
export const MAX_THUMB_HEIGHT = 1024;
/** The fewest milliseconds between two stills of one task (rule 870), and the runs and hours a kept still lives (rule 871). */
export const THUMB_EVERY_MS = 4000;
export const MAX_THUMB_RUNS = 20;
/** The most `thumbs` with `on` true that one connection is heard in a minute (rule 868); the rest are ignored. */
export const THUMBS_PER_MINUTE = 30;
export const THUMB_KEPT_MS = 24 * 60 * 60_000;
/**
 * How long, and for how many tasks, a task's page still is kept (rule 871): as long as the task's own record is (`JOURNAL_RETENTION_DAYS`), so a task
 * listed has its last page, and at most the newest `STILL_KEPT_RUNS` of them, at most 37 MB sealed (`MAX_STILL_SEALED_BYTES` a task). The small stills of
 * `thumbs` stay a day and `MAX_THUMB_RUNS` of them: they are the live picture, not the record.
 */
export const STILL_KEPT_MS = JOURNAL_RETENTION_DAYS * 24 * 60 * 60_000;
export const STILL_KEPT_RUNS = 400;

/**
 * The most bytes a sealed page still holds (rule 891): a picture of at most 92000 bytes, the page's host (at most 255, with the byte that says how
 * long it is) and the envelope around them; 93000 bytes are 124000 characters of base64url, within a frame (rule 1).
 */
export const MAX_STILL_SEALED_BYTES = 93_000;
export const MAX_STILL_SEALED_TEXT = Math.ceil((MAX_STILL_SEALED_BYTES * 4) / 3);
/** The widest and tallest a page still's picture is, in pixels (rule 891). */
export const MAX_STILL_WIDTH = 768;
export const MAX_STILL_HEIGHT = 1536;
/** The most bytes of the picture of a page still, and of the host of the page it shows (rule 891). */
export const MAX_STILL_PICTURE_BYTES = 92_000;
export const MAX_STILL_HOST_BYTES = 255;
/** The most `still_get` one connection is heard in a minute (rule 890); the rest are answered `still_none`. */
export const STILLS_PER_MINUTE = 30;

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The context a page still's envelope is sealed under: as a still's (rule 869), with its own id so one is never taken for the other (rule 891). */
export function stillContext(runId: string, at: number): { readonly use: "blob"; readonly scope: "conversation"; readonly id: string } {
  return { use: "blob", scope: "conversation", id: `still:${runId}:${at}` };
}

/** A host as a page still names it (rule 891): the labels of a name as the address bar writes it, in ASCII (punycode for the rest), at most 255 characters, or none. */
const STILL_HOST = /^(?:[A-Za-z0-9.-]{1,255})?$/;

/**
 * What a page still seals (rule 891): one byte, the length of the page's host, the host in ASCII (none for a host the page has not), and the JPEG.
 * The host is what the picture was taken on, so a caption never names another page than the picture shows. Undefined for a host or a picture past
 * its limit.
 */
export function packStill(host: string, picture: Uint8Array): Uint8Array | undefined {
  if (!STILL_HOST.test(host) || picture.length > MAX_STILL_PICTURE_BYTES) {
    return undefined;
  }
  const packed = new Uint8Array(1 + host.length + picture.length);
  packed[0] = host.length;
  for (let index = 0; index < host.length; index++) {
    packed[1 + index] = host.charCodeAt(index);
  }
  packed.set(picture, 1 + host.length);
  return packed;
}

/** What `packStill` made, taken apart; undefined for anything else. */
export function unpackStill(packed: Uint8Array): { readonly host: string; readonly picture: Uint8Array } | undefined {
  const length = packed[0];
  if (length === undefined || packed.length < 1 + length + 1) {
    return undefined;
  }
  const host = String.fromCharCode(...packed.subarray(1, 1 + length));
  return STILL_HOST.test(host) ? { host, picture: packed.subarray(1 + length) } : undefined;
}

/** The context a still's envelope is sealed under: the backend API spec's blob context of the `conversation` scope, never stored at the backend (rule 869). */
export function thumbContext(runId: string, at: number): { readonly use: "blob"; readonly scope: "conversation"; readonly id: string } {
  return { use: "blob", scope: "conversation", id: `thumb:${runId}:${at}` };
}

// A device says it is looking at a screen that shows task stills, or that it is not (rule 868). Never answered.
export const thumbsFrameSchema = z.strictObject({ type: z.literal("thumbs"), on: z.boolean() });
// One still of a browser task's page (rule 869).
export const thumbFrameSchema = z.strictObject({
  type: z.literal("thumb"),
  runId: z.string().regex(ID),
  at: z.int().min(0),
  w: z.int().min(1).max(MAX_THUMB_WIDTH),
  h: z.int().min(1).max(MAX_THUMB_HEIGHT),
  sealed: z.string().min(1).max(MAX_THUMB_SEALED_TEXT).regex(BASE64URL),
});

// A device asks for the best picture a task's page has, at near full size when there is one (rule 890), and is answered by a `still` or a `still_none`.
export const stillGetFrameSchema = z.strictObject({ type: z.literal("still_get"), runId: z.string().regex(ID) });
// One page still (rule 891): the picture and the host it was taken on, sealed.
export const stillFrameSchema = z.strictObject({
  type: z.literal("still"),
  runId: z.string().regex(ID),
  at: z.int().min(0),
  w: z.int().min(1).max(MAX_STILL_WIDTH),
  h: z.int().min(1).max(MAX_STILL_HEIGHT),
  sealed: z.string().min(1).max(MAX_STILL_SEALED_TEXT).regex(BASE64URL),
});
// A task has no page still, or its connection may not have one (rule 892).
export const stillNoneFrameSchema = z.strictObject({ type: z.literal("still_none"), runId: z.string().regex(ID) });

export type StillGetFrame = z.infer<typeof stillGetFrameSchema>;
export type StillFrame = z.infer<typeof stillFrameSchema>;
export type StillNoneFrame = z.infer<typeof stillNoneFrameSchema>;
export type ThumbsFrame = z.infer<typeof thumbsFrameSchema>;
export type ThumbFrame = z.infer<typeof thumbFrameSchema>;

/** The frames of the stills, by who sends them. */
export const THUMB_CLIENT_TYPES = ["thumbs"] as const;
export const THUMB_SERVER_TYPES = ["thumb"] as const;
/** The frames of the page stills (rules 890 to 892), by who sends them. */
export const STILL_CLIENT_TYPES = ["still_get"] as const;
export const STILL_SERVER_TYPES = ["still", "still_none"] as const;

/**
 * Whether a still of `w` x `h` pixels that came to `bytes` is a picture of a page with nothing on it yet: a flat colour. A JPEG of one is little more
 * than its own tables (about 600 bytes) and a pinch per block, where a page with words or pictures in it is several times that. The box takes a
 * still the moment a task ends or a page is reached, so now and then it is of a page that has not painted: a cream rectangle that would stand for the
 * task in its row and its detail. Measured on a flat page and on a sparse one (a sign-in form: three boxes and two lines) at the widths and qualities the box takes (apps/browser: 40 down to 15): flat 1.1 kB at 128 wide and 2.6 kB at 256, the sparse page 2.2 kB and 4.3 kB at the lowest quality, the cut between them with about 800 bytes each side.
 */
export function looksBlank(bytes: number, w: number, h: number): boolean {
  return bytes < BLANK_BASE_BYTES + (w <= MAX_THUMB_WIDTH ? BLANK_BYTES_PER_PIXEL : BLANK_BYTES_PER_PIXEL_FULL) * w * h;
}
const BLANK_BASE_BYTES = 600;
const BLANK_BYTES_PER_PIXEL = 0.022;
/** A page at near full size (rule 181, qualities 50 down to 22): flat is about 0.0163 a pixel and the sparse page 0.0212 at the lowest quality. */
const BLANK_BYTES_PER_PIXEL_FULL = 0.0185;
