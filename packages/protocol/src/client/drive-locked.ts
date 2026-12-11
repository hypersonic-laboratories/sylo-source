// The Locked folder's frames (client protocol, change `drive_locked`): a device sets the lock up, lists what is locked, moves items in with a presence-signed `lock-put`
// statement, rewrites a locked item's sealed record and answers a request to open Locked for one piece of work. Every member that holds a key, a name or a place is
// inside a seal the device made: the server's frames carry the outer form of a locked record and nothing it could read.
import * as z from "zod";
import { lockPasswordRecordSchema } from "./drive-locked-pw.ts";

const b64u = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);
// files.ts imports this file, so the item id and the codes are spelled here as it spells them
const itemId = z.string().regex(/^[fd][A-Za-z0-9_-]{21}$/);
const lockCodes = ["no_keys", "busy", "unavailable", "not_found", "full", "invalid", "limit_reached"] as const;
const opId = z.string().min(1).max(64);
/** The lock's id and key id: 16 random bytes each, base64url. */
const lockBytes = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
/** The lock's public key: 32 bytes, base64url. */
const lockKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** The most a statement takes as base64url text: a few hundred bytes of CBOR with a signature, with room. */
export const LOCK_STATEMENT_MAX = 8192;
/** The most the sealed record of a locked item takes, as bytes: its name, its place and the details, sealed. */
export const LOCKED_SEALED_MAX = 16_384;
/** The most items one opening or one page of locked items names. */
export const LOCKED_ITEMS_MAX = 200;

export const lockStatement = b64u(LOCK_STATEMENT_MAX);
const sealedText = b64u(Math.ceil((LOCKED_SEALED_MAX * 4) / 3) + 4);

/** An item key sealed to the activation of the Durable Object that asked, for one opening (crypto objects, rule 306): 80 bytes. */
export const lockReleaseSchema = z.strictObject({ item: itemId, sealed: b64u(512) });
/** With a move out of Locked: the opening that releases the keys of the items moved (its `work` is the move's `opId`). */
export const lockOpensSchema = z.strictObject({ statement: lockStatement, releases: z.array(lockReleaseSchema).min(1).max(LOCKED_ITEMS_MAX) });
export type LockOpens = z.infer<typeof lockOpensSchema>;

// A device sets Locked up once: its id, key id and public key (the secret stays in the device's vault). Answered by one `files_result`.
export const lockSetupFrameSchema = z.strictObject({ type: z.literal("lock_setup"), opId, lock: lockBytes, kid: lockBytes, lp: lockKey });
// A device deletes Locked for good: every locked item, and the lock. Answered by one `files_result`.
export const lockDeleteFrameSchema = z.strictObject({ type: z.literal("lock_delete"), opId });
// A device asks for the lock's public record and one page of locked items, after the id it last had.
export const lockedListFrameSchema = z.strictObject({ type: z.literal("locked_list"), requestId: opId, after: itemId.exactOptional() });
// A device rewrites a locked item's inner record (a rename, a place inside Locked): sealed by the device under the item's key; the server writes the next version unread.
export const lockedUpdateFrameSchema = z.strictObject({ type: z.literal("locked_update"), opId, id: itemId, sealed: sealedText });
// A device makes a folder inside Locked: its id (a folder's, drawn by the device), its item key wrapped to the lock's public key and its sealed record (name and place), with the `lock-put`
// statement the person's check signed naming that id. The object writes the locked folder record unread. Answered by one `files_result` with the id.
export const lockedMakeFrameSchema = z.strictObject({
  type: z.literal("locked_make"),
  opId,
  id: z.string().regex(/^d[A-Za-z0-9_-]{21}$/),
  wrap: b64u(128),
  sealed: sealedText,
  lockPut: lockStatement,
});
// A device answers `lock_open_request`: the statement the person's check signed and the item keys it releases; or declines it.
export const lockOpenFrameSchema = z.strictObject({ type: z.literal("lock_open"), request: opId, ...lockOpensSchema.shape });
/** The most files one check puts into Locked (the statement names up to 10000; a frame carries their ids). */
export const MAX_LOCKED_BATCH = 100;
/**
 * With `file_put` part 1: the file is already inner-sealed on the device (each piece sealed under an item key; the stream is the pieces one after the other, every one but the last
 * exactly one piece long and the last padded to a step), so the object only outer-seals what it gets. `id` is the file's id (drawn by the device, which wraps the item key to it),
 * `wrap` the item key wrapped to the lock's public key, `sealed` the item's record and `lockPut` the statement the person's check signed naming `id` (or, with `batch`, every file of that batch).
 */
export const lockedUploadSchema = z.strictObject({
  id: z.string().regex(/^f[A-Za-z0-9_-]{21}$/),
  wrap: b64u(128),
  sealed: sealedText,
  lockPut: lockStatement,
  // Several files into Locked at once ask the person's check once: `lockPut` then names all of `batch` (which holds `id`), and each file's upload carries the same statement and list.
  batch: z
    .array(z.string().regex(/^f[A-Za-z0-9_-]{21}$/))
    .min(2)
    .max(MAX_LOCKED_BATCH)
    .exactOptional(),
});
export type LockedUpload = z.infer<typeof lockedUploadSchema>;
export const lockOpenDeclinedFrameSchema = z.strictObject({ type: z.literal("lock_open_declined"), request: opId });

/** A locked item as the object holds it: the outer form of its record, which names nothing but the lock. */
export const lockedItemSchema = z.strictObject({
  id: itemId,
  lock: lockBytes,
  kid: lockBytes,
  wrap: b64u(128),
  sealed: sealedText,
  size: z.int().min(0),
  version: z.int().min(1),
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  // With `drive_trash`: when the item was moved to Trash (ms), on a trash root only, taken from the outer form and never from `sealed`.
  trashed: z.int().min(0).exactOptional(),
});
/** The lock's public record: what a device needs to move an item in. */
export const lockInfoSchema = z.strictObject({
  lock: lockBytes,
  kid: lockBytes,
  lp: lockKey,
  made: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  /** With `drive_locked`: the password wrap, when the lock has a password. */
  pw: lockPasswordRecordSchema.exactOptional(),
});
export type LockInfo = z.infer<typeof lockInfoSchema>;
export const lockedPageFrameSchema = z
  .strictObject({
    type: z.literal("locked_page"),
    requestId: opId,
    info: lockInfoSchema.exactOptional(),
    items: z.array(lockedItemSchema).max(LOCKED_ITEMS_MAX),
    next: itemId.exactOptional(),
    code: z.enum(lockCodes).exactOptional(),
  })
  .refine((page) => page.code === undefined || (page.items.length === 0 && page.info === undefined && page.next === undefined), {
    message: "a code and nothing else",
  });
// To every full device: your Sylo asks to look in Locked for the request `request`; the card is the app's words, with the person's own last message `said` quoted.
export const lockOpenRequestFrameSchema = z.strictObject({ type: z.literal("lock_open_request"), request: opId, said: z.string().max(2000).exactOptional() });

// To every full device: your Sylo asks to move these items into Locked (the card is the app's words, the names and the count the host's); the person's check signs the `lock-put`
// and the device then sends `items_move` with `locked` and the statement. Nothing moves from this frame.
export const lockPutRequestFrameSchema = z.strictObject({
  type: z.literal("lock_put_request"),
  request: opId,
  items: z
    .array(z.strictObject({ id: itemId, name: z.string().min(1).max(255) }))
    .min(1)
    .max(50),
});

export type LockSetupFrame = z.infer<typeof lockSetupFrameSchema>;
export type LockDeleteFrame = z.infer<typeof lockDeleteFrameSchema>;
export type LockedListFrame = z.infer<typeof lockedListFrameSchema>;
export type LockedMakeFrame = z.infer<typeof lockedMakeFrameSchema>;
export type LockedUpdateFrame = z.infer<typeof lockedUpdateFrameSchema>;
export type LockOpenFrame = z.infer<typeof lockOpenFrameSchema>;
export type LockOpenDeclinedFrame = z.infer<typeof lockOpenDeclinedFrameSchema>;
export type LockedItem = z.infer<typeof lockedItemSchema>;
export type LockedPageFrame = z.infer<typeof lockedPageFrameSchema>;
export type LockPutRequestFrame = z.infer<typeof lockPutRequestFrameSchema>;
export type LockOpenRequestFrame = z.infer<typeof lockOpenRequestFrameSchema>;

/** The client frame types this capability adds. */
export const DRIVE_LOCKED_CLIENT_FRAMES = [
  "lock_setup",
  "lock_delete",
  "locked_list",
  "locked_update",
  "locked_make",
  "lock_open",
  "lock_open_declined",
] as const;

/** Every frame of the capability a device sends. */
export type LockedFrame = LockSetupFrame | LockDeleteFrame | LockedListFrame | LockedUpdateFrame | LockedMakeFrame | LockOpenFrame | LockOpenDeclinedFrame;

// The two records the object keeps (sealed under `files`; the object reads both, and no part of either names a file).
const recordBytes = b64u(4 * LOCKED_SEALED_MAX);
const blobId = z.string().min(1).max(64);
export const lockInfoRecordSchema = z.strictObject({
  v: z.literal(1),
  lock: lockBytes,
  kid: lockBytes,
  lp: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  made: z.int().min(0),
  pw: lockPasswordRecordSchema.exactOptional(),
});
export type LockInfoRecord = z.infer<typeof lockInfoRecordSchema>;

/** A locked item's record as the object reads it (the outer layer only). `size` and `sha256` are of the inner-sealed pieces, so an integrity check needs no key. */
export const lockedRecordSchema = z
  .strictObject({
    // Version 2 (capability `drive_trash`) while the item is in Trash, written only then; a restore writes version 1 again.
    v: z.union([z.literal(1), z.literal(2)]),
    locked: z.strictObject({ lock: lockBytes, kid: lockBytes, wrap: recordBytes, sealed: recordBytes }),
    size: z.int().min(0),
    sha256: recordBytes,
    pieces: z.array(blobId).max(512),
    words: blobId.exactOptional(),
    thumb: blobId.exactOptional(),
    at: z.int().min(0),
    trashed: z.strictObject({ at: z.int().min(0) }).exactOptional(),
  })
  .refine((record) => (record.v === 2) === (record.trashed !== undefined), { message: "version 2 is a trashed record, and only version 2 has trashed" });
export type LockedRecord = z.infer<typeof lockedRecordSchema>;
