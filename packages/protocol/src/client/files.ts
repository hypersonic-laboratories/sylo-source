// The person's Files (the client protocol, rules 767 to 780): what they keep, such as a download a browser task kept or a file a task made, each
// sealed under `files` as one record and the blobs beside it in the backend. This file is what the frames and the server share: a file's
// reference, its limits and the frames a device lists, fetches and deletes them with, and the person's storage as one number.
//
// A file's name, folder, type and bytes are the person's content: they travel only in frames to the person's own connections and sealed in
// their store, never in a log line, an error report, a push notification or analytics. Logs hold counts and codes.
import * as z from "zod";
import { ARTIFACT_ID, artifactRefSchema } from "./artifacts.ts";
import { driveAppIdSchema, driveAppUsageSchema, drivePartSchema, drivePlaceSchema, inBarOrder, MAX_USAGE_APPS, MAX_USAGE_PLACES, partsTotal } from "./drive.ts";
import { lockedUploadSchema, lockOpensSchema, lockStatement } from "./drive-locked.ts";
import { THUMB_MAX_BYTES, THUMB_MAX_MS, THUMB_MAX_SIDE, thumbMimes, thumbRefSchema } from "./library-thumbs.ts";

/** The minor that added Files (rules 767 to 780). */
export const FILES_MINOR = 72;

/** A file's id (rule 768): `f` and 21 characters of the base64url alphabet, made by the server and never reused. */
export const FILE_ID = /^f[A-Za-z0-9_-]{21}$/;
/** The most bytes of one file (rule 769), until sealing streams. */
export const MAX_FILE_BYTES = 10_485_760;
/** With the capability `drive_big_files`: the most bytes of one file a device uploads and downloads, passing through the object one piece at a time. `MAX_FILE_BYTES` stays what the object opens whole. */
export const MAX_DRIVE_FILE_BYTES = 5_368_709_120;
/** The most pieces and parts of a file of `MAX_DRIVE_FILE_BYTES`: 5120 and 81920. */
export const MAX_DRIVE_PIECES = 5120;
export const MAX_DRIVE_PARTS = 81_920;
/** With `drive_big_files`: the most pieces one `file_get` names, and the bytes a device keeps sent beyond the last `file_put_ack`'s `stored`, and the most the object admits unstored before ending the upload `busy`. */
export const MAX_GET_PIECES = 4;
export const UPLOAD_CREDIT_BYTES = 4_194_304;
export const UPLOAD_ADMIT_BYTES = 8_388_608;
/** The longest name and folder, in code points (rule 768). */
export const MAX_FILE_NAME = 255;
export const MAX_FILE_PATH = 255;
/** With the capability `drive_folders`: the longest path a model or a client writes, in code points; a `FileRef.path` stays at `MAX_FILE_PATH`. */
export const MAX_DEEP_PATH = 4096;
/** With `drive_folders`: how deep folders go, how many items one folder holds directly, and how many items one move or delete names. */
export const MAX_FOLDER_DEPTH = 64;
export const MAX_FOLDER_ITEMS = 10_000;
export const MAX_ITEMS_PER_OP = 500;
/** The most uploads one connection runs at once (capability `drive_folders`). */
export const MAX_OPEN_UPLOADS = 3;
/** A folder's id: `d` and 21 characters of the base64url alphabet, made by the server. */
export const FOLDER_ID = /^d[A-Za-z0-9_-]{21}$/;
/** How long an item stays in Trash before it is deleted for good, in days (capability `drive_trash`): a client reads it for "Deleted in N days". */
export const TRASH_DAYS = 30;
/** The longest media type, in characters (rule 768). */
export const MAX_FILE_MEDIA = 127;
/** The most files one `files_page` lists (rule 775). */
export const MAX_FILES_PAGE = 50;
/** The most bytes of files one `files_page` holds, so the page fits a frame whatever the names are (rule 775). */
export const MAX_FILES_PAGE_BYTES = 120_000;
/** The most folder nodes one `files_page` carries (capability `drive_folders`). */
export const MAX_FILES_PAGE_FOLDERS = 500;
/** The bytes of one `file_body` part, before base64url (rule 777): its text fits a frame. */
export const FILE_PART_BYTES = 65_536;
/** The staging area's caps (rule 773): what waits for a `files` key, in your Sylo's own storage. */
export const MAX_WAITING_FILES = 50;
export const MAX_WAITING_BYTES = 262_144_000;
/** What one task or turn may keep (rule 774): at most 20 files and 100000000 bytes. */
export const MAX_WORK_FILES = 20;
export const MAX_WORK_FILE_BYTES = 100_000_000;

/** Where a file came from (rule 768). A later minor may add kinds; a client shows one it doesn't know as `device`. */
export const fileSourceKinds = ["download", "output", "attachment", "document", "device"] as const;
/** Why a list, a fetch, a delete or a usage was refused, in the order the server checks (rule 779). A later minor may add to them. */
export const fileCodes = ["no_keys", "busy", "unavailable", "not_found", "full"] as const;
/** What a `files_result` of the folder and upload frames may also say (capability `drive_folders`): a move into itself or a bad name, and a limit. */
export const driveFolderCodes = ["invalid", "limit_reached"] as const;
export const fileOutcomes = ["done", "refused"] as const;

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// A format character (\p{Cf}): the tag block, zero-width characters, the soft hyphen, the byte-order mark and the bidirectional controls, which can
// hide text in a name or swap an extension in front of the dot. A name holds none (rule 768).
const FORMAT_CHARACTERS = /\p{Cf}/gu;

/** Whether `name` is one a file may be called: exactly what `fileNameOf` would make of it, so 1 to 255 code points of well-formed text and nothing else. */
export function isFileName(name: string): boolean {
  return fileNameOf(name) === name;
}

/**
 * Whether `path` is a folder a file may be in (rule 768): names as `isFileName` takes them, joined by `/`, none `.` or `..`, at most 255 code
 * points in all. The empty folder is none, and is never written.
 */
export function isFilePath(path: string): boolean {
  if (path === "" || [...path].length > MAX_FILE_PATH) {
    return false;
  }
  return path.split("/").every((part) => isFileName(part) && part !== "." && part !== "..");
}

/** Whether `path` is a folder path as a model or a client writes it with `drive_folders`: `isFilePath`'s rules, at most `MAX_DEEP_PATH` code points. */
export function isDeepPath(path: string): boolean {
  if (path === "" || [...path].length > MAX_DEEP_PATH) {
    return false;
  }
  return path.split("/").every((part) => isFileName(part) && part !== "." && part !== "..");
}

/**
 * Turns any text into a file's name (rule 768): format characters are dropped, control characters and separators become spaces, a slash or a
 * backslash a dash, runs of white space one space, cut at 255 code points. Undefined when nothing is left or the name is `.` or `..`.
 */
export function fileNameOf(text: string): string | undefined {
  const flat = text
    .toWellFormed()
    .replace(FORMAT_CHARACTERS, "")
    .replace(/[\p{Cc}\u2028\u2029]/gu, " ")
    .replace(/[/\\]/gu, "-")
    .replace(/\s+/gu, " ")
    .trim();
  const cut = [...flat].slice(0, MAX_FILE_NAME).join("").trim();
  return cut === "" || cut === "." || cut === ".." ? undefined : cut;
}

export const fileId = z.string().regex(FILE_ID);
export const folderId = z.string().regex(FOLDER_ID);
/** An item of the Drive's tree: a file or a folder. */
export const itemId = z.string().regex(/^[fd][A-Za-z0-9_-]{21}$/);
const deviceIdText = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** A Hub app's id, as a file row names it in the clear beside the row: the id the Drive's app lines carry. */
const hubAppId = driveAppIdSchema;
/** The bounds a picture's size and a document's pages are kept within (change `drive_folders`): a value outside them is dropped, never kept. */
export const MAX_PIXELS = 65_535;
export const MAX_PAGES = 100_000;
const sha256Text = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** Where a file came from as a reference tells it: a download names the page's origin when it knows one. */
export const fileSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("download"),
    origin: z
      .url({ protocol: /^https?$/ })
      .max(2048)
      .exactOptional(),
  }),
  z.strictObject({ kind: z.literal("output") }),
  z.strictObject({ kind: z.literal("attachment") }),
  z.strictObject({ kind: z.literal("document") }),
  z.strictObject({ kind: z.literal("device") }),
]);

/**
 * A file as a client holds it, in a `file` frame and a `files_page` alike (rule 770). `waiting` is true while it waits for a `files` key in your
 * Sylo's own storage, where it is lost if that storage is (rule 773); `words` whether words were read from it.
 */
export const fileRefSchema = z.strictObject({
  id: fileId,
  name: z.string().refine(isFileName, "1 to 255 code points, one line, no slash, no white space at either end"),
  media: z
    .string()
    .min(1)
    .max(MAX_FILE_MEDIA)
    .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/),
  size: z.int().min(0).max(MAX_DRIVE_FILE_BYTES),
  sha256: sha256Text,
  path: z.string().refine(isFilePath, "folder names joined by a slash").exactOptional(),
  source: fileSourceSchema,
  at: z.string().regex(ISO_TIME),
  waiting: z.boolean(),
  words: z.boolean(),
  // From minor 162: the stored thumbnail's reference (rule 1002), left out for an older connection.
  thumb: thumbRefSchema.exactOptional(),
  // With the capability `app_folders`: the Hub app the row is counted as (the one on the Drive's app line), whether the row is in that app's own folder, which only
  // Clear and Remove delete, and the app a file the person saved came from. Left out for a connection that did not say it.
  app: hubAppId.exactOptional(),
  appFolder: z.literal(true).exactOptional(),
  fromApp: hubAppId.exactOptional(),
  // With the capability `drive_folders` (and `path` still derived from the tree, for a client that reads only that): the folder it is in, when it was last renamed or moved,
  // the device that uploaded it and what that device read of it. All sealed in the record; left out for a connection that did not say the capability.
  folder: folderId.exactOptional(),
  changed: z.string().regex(ISO_TIME).exactOptional(),
  device: deviceIdText.exactOptional(),
  w: z.int().min(1).max(MAX_PIXELS).exactOptional(),
  h: z.int().min(1).max(MAX_PIXELS).exactOptional(),
  taken: z.string().regex(ISO_TIME).exactOptional(),
  pages: z.int().min(1).max(MAX_PAGES).exactOptional(),
  // With the capability `drive_trash`: when it was moved to Trash (ms), on a trash root only. Left out for a connection that did not say it.
  trashed: z.int().min(0).exactOptional(),
});
export type FileRef = z.infer<typeof fileRefSchema>;

/** A cursor into the list: opaque to a client, 1 to 80 characters of the id alphabet and the dot (rule 775). */
export const fileCursor = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9_.-]+$/);

/** The bytes of one piece of a file, each its own blob (rule 769): what one call of the crypto core seals and opens whole. */
export const FILE_PIECE_BYTES = 1_048_576;
/** The most code points of words kept beside a file, as a download's words are cut (the commands spec, rule 130). */
export const MAX_FILE_WORDS = 100_000;
const BLOB_ID = /^[A-Za-z0-9_-]{22}$/;

/**
 * A file's record's plaintext, version 1 (rule 768), sealed under `files` as a record of the kind `file` whose id is the file's: its name, type
 * found from its bytes, size and SHA-256, its folder, where it came from and when, the blobs its bytes are in, in order, and the blob of its
 * words, when any were read. Written as JSON with these members alone.
 */
export const fileRecordSchema = z
  .strictObject({
    v: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    name: z.string().refine(isFileName),
    media: z.string().min(1).max(MAX_FILE_MEDIA),
    size: z.int().min(0).max(MAX_DRIVE_FILE_BYTES),
    sha256: sha256Text,
    path: z.string().refine(isFilePath).exactOptional(),
    // Version 2 (capability `drive_folders`): `folder` in place of `path`, when it was last renamed or moved, and the details a device read before it uploaded.
    folder: folderId.exactOptional(),
    changed: z.int().min(0).exactOptional(),
    device: deviceIdText.exactOptional(),
    w: z.int().min(1).max(MAX_PIXELS).exactOptional(),
    h: z.int().min(1).max(MAX_PIXELS).exactOptional(),
    taken: z.int().min(0).exactOptional(),
    pages: z.int().min(1).max(MAX_PAGES).exactOptional(),
    // Version 3 (capability `drive_trash`): version 2 while the item is in Trash, written only then; a restore writes version 2 again.
    trashed: z.strictObject({ at: z.int().min(0) }).exactOptional(),
    source: fileSourceSchema,
    at: z.int().min(0),
    pieces: z
      .array(z.string().regex(BLOB_ID))
      .max(MAX_DRIVE_PIECES)
      .refine((pieces) => new Set(pieces).size === pieces.length, "no blob twice"),
    words: z.strictObject({ blob: z.string().regex(BLOB_ID), chars: z.int().min(1).max(MAX_FILE_WORDS), cut: z.boolean() }).exactOptional(),
    // The blob of the stored thumbnail, what it was made of and by which renderer, and what it is (rules 1002 and 1007).
    thumb: z
      .strictObject({
        blob: z.string().regex(BLOB_ID),
        of: z.string().min(1).max(64),
        r: z.int().min(1).max(255),
        mime: z.enum(thumbMimes),
        w: z.int().min(1).max(THUMB_MAX_SIDE),
        h: z.int().min(1).max(THUMB_MAX_SIDE),
        bytes: z.int().min(1).max(THUMB_MAX_BYTES),
        // A video's length in ms (capability `drive_media`).
        ms: z.int().min(1).max(THUMB_MAX_MS).exactOptional(),
      })
      .exactOptional(),
  })
  .refine((record) => (record.v === 3) === (record.trashed !== undefined), { message: "version 3 is a trashed record, and only version 3 has trashed" })
  .refine(
    (record) =>
      record.v >= 2
        ? record.path === undefined
        : record.folder === undefined &&
          record.changed === undefined &&
          record.device === undefined &&
          record.w === undefined &&
          record.h === undefined &&
          record.taken === undefined &&
          record.pages === undefined,
    { message: "version 1 has a path and none of version 2's members; version 2 has a folder and no path" },
  );
export type FileRecord = z.infer<typeof fileRecordSchema>;

/**
 * A folder's record's plaintext, version 1 (change `drive_folders`), sealed under `files` as a record of the kind `folder` whose id is the folder's: its name, the folder it
 * is in (none at the top), when it was made and when it was last renamed or moved. Written as JSON with these members alone.
 */
export const folderRecordSchema = z
  .strictObject({
    v: z.union([z.literal(1), z.literal(2)]),
    name: z.string().refine(isFileName),
    parent: folderId.exactOptional(),
    at: z.int().min(0),
    changed: z.int().min(0),
    // Version 2 (capability `drive_trash`): version 1 while the folder is in Trash, written only then; a restore writes version 1 again.
    trashed: z.strictObject({ at: z.int().min(0) }).exactOptional(),
  })
  .refine((record) => (record.v === 2) === (record.trashed !== undefined), { message: "version 2 is a trashed record, and only version 2 has trashed" });
export type FolderRecord = z.infer<typeof folderRecordSchema>;

/** The person's storage (rule 780): the bytes everything kept uses, and the plan's limit, both in bytes; `local` is read but no server sends it now (rule 956). */
export const usageSchema = z.strictObject({ used: z.int().min(0), limit: z.int().min(1), local: z.int().min(0).exactOptional() });
export type Usage = z.infer<typeof usageSchema>;

// A device asks for the person's files, newest first, a page at a time (rule 775). The answer is one `files_page`.
// With the capability `drive_folders`, `folder` lists one folder's direct files (`"root"` for the top), newest first, and the first page of a list carries `folders`.
export const filesListFrameSchema = z.strictObject({
  type: z.literal("files_list"),
  requestId: z.string().min(1).max(64),
  cursor: fileCursor.exactOptional(),
  // With `drive_trash`, `"trash"` lists the trash roots that are not locked, newest trashed first.
  folder: z.union([folderId, z.literal("root"), z.literal("trash")]).exactOptional(),
});
// A device asks for one file's bytes (rule 777). The answer is its `file_body` parts, in order, or one with a code.
// With the capability `drive_big_files`, `pieces` asks for `count` (1 to `MAX_GET_PIECES`) of the file's pieces from piece `from`: the answer's parts are those pieces' bytes, numbered from 1.
// A whole `file_get` of a file over `MAX_FILE_BYTES` is answered `unavailable`.
export const fileGetFrameSchema = z.strictObject({
  type: z.literal("file_get"),
  requestId: z.string().min(1).max(64),
  id: fileId,
  pieces: z
    .strictObject({
      from: z
        .int()
        .min(0)
        .max(MAX_DRIVE_PIECES - 1),
      count: z.int().min(1).max(MAX_GET_PIECES),
    })
    .exactOptional(),
});
// The person deletes a file, for good (rule 778): a device sends it once its Undo has passed. Answered by one `files_result`.
export const fileDeleteFrameSchema = z.strictObject({ type: z.literal("file_delete"), opId: z.string().min(1).max(64), id: fileId });
// With the capability `app_folders`: the person keeps an app's own files as theirs (Save its files to Drive), clears an app's data, or saves a copy of one file of an app's
// folder. Each is answered by one `files_result`; a copy a Drive without room cannot hold is refused `full`.
const hubAppFrame = { opId: z.string().min(1).max(64), app: hubAppId };
export const appFilesKeepFrameSchema = z.strictObject({ type: z.literal("app_files_keep"), ...hubAppFrame });
export const appClearFrameSchema = z.strictObject({ type: z.literal("app_clear"), ...hubAppFrame });
export const fileCopyFrameSchema = z.strictObject({ type: z.literal("file_copy"), opId: z.string().min(1).max(64), id: fileId });
// With the capability `drive_folders`: a device adds a file in parts of at most `FILE_PART_BYTES`, answered once by a `files_result` (done with the new file's `id` and the `name`
// used, or refused). Part 1 carries what describes the whole: its size, SHA-256, name, folder, a hint of its kind and what the device read of it; later parts carry none of that.
const firstPartMembers = ["total", "name", "folder", "kind", "w", "h", "taken", "pages", "locked"] as const;
export const filePutFrameSchema = z
  .strictObject({
    type: z.literal("file_put"),
    opId: z.string().min(1).max(64),
    part: z.int().min(1),
    parts: z.int().min(1).max(MAX_DRIVE_PARTS),
    data: z
      .string()
      .max(Math.ceil((FILE_PART_BYTES * 4) / 3))
      .regex(/^[A-Za-z0-9_-]*$/),
    total: z.int().min(0).max(MAX_DRIVE_FILE_BYTES).exactOptional(),
    sha256: sha256Text.exactOptional(),
    name: z.string().min(1).max(1024).exactOptional(),
    folder: folderId.exactOptional(),
    kind: z.enum(["photo", "file"]).exactOptional(),
    // what the device read before uploading; the server checks bounds and keeps them only for a picture or a video
    w: z.int().min(0).max(Number.MAX_SAFE_INTEGER).exactOptional(),
    h: z.int().min(0).max(Number.MAX_SAFE_INTEGER).exactOptional(),
    taken: z.int().min(0).max(Number.MAX_SAFE_INTEGER).exactOptional(),
    pages: z.int().min(0).max(Number.MAX_SAFE_INTEGER).exactOptional(),
    // With `drive_locked`: the file is already sealed for Locked on the device (`lockedUploadSchema`); it names no folder and no detail outside the seal.
    locked: lockedUploadSchema.exactOptional(),
  })
  .refine((put) => put.part <= put.parts, { message: "part is at most parts" })
  .refine((put) => put.locked === undefined || [put.folder, put.kind, put.w, put.h, put.taken, put.pages].every((member) => member === undefined), {
    message: "a locked upload names nothing outside its seal",
  })
  .refine(
    (put) =>
      put.part === 1
        ? put.total !== undefined && put.name !== undefined && put.parts === Math.max(1, Math.ceil(put.total / FILE_PART_BYTES))
        : firstPartMembers.every((member) => put[member] === undefined),
    { message: "part 1 describes the file and later parts only carry data" },
  )
  // The whole's SHA-256 is on part 1, or (with `drive_big_files`, so the file is read once) on the last part when part 1 has none: exactly one of the two.
  .refine((put) => (put.part === 1 ? put.sha256 !== undefined || put.parts > 1 : put.sha256 === undefined || put.part === put.parts), {
    message: "the SHA-256 is on part 1 or on the last part",
  });
// With the capability `drive_folders`, each answered by one `files_result`.
export const folderMakeFrameSchema = z.strictObject({
  type: z.literal("folder_make"),
  opId: z.string().min(1).max(64),
  name: z.string().min(1).max(1024),
  parent: folderId.exactOptional(),
});
const itemIds = z
  .array(itemId)
  .min(1)
  .max(MAX_ITEMS_PER_OP)
  .refine((items) => new Set(items).size === items.length, "none twice");
export const itemsMoveFrameSchema = z.strictObject({
  type: z.literal("items_move"),
  opId: z.string().min(1).max(64),
  items: itemIds,
  to: folderId.exactOptional(),
  // With `drive_locked`: into Locked (`locked`, with the `lockPut` statement the person's check signed), or out of it (`opens`: the opening that releases the keys of `items`).
  locked: z.literal(true).exactOptional(),
  lockPut: lockStatement.exactOptional(),
  opens: lockOpensSchema.exactOptional(),
});
export const itemRenameFrameSchema = z.strictObject({
  type: z.literal("item_rename"),
  opId: z.string().min(1).max(64),
  id: itemId,
  name: z.string().min(1).max(1024),
});
export const itemsDeleteFrameSchema = z.strictObject({ type: z.literal("items_delete"), opId: z.string().min(1).max(64), items: itemIds });
// With the capability `drive_trash`, each answered by one `files_result`: the person moves items to Trash (the server sets the time), restores trash roots, or deletes every trash
// root for good (`locked: true` for the Locked ones, which only Locked's screen empties).
// With the capability `doc_trash`, `docs` names documents and pictures your Sylo made beside the files and folders (an id of theirs can't be told from one of `items`), and
// `items` may then be empty: 1 to `MAX_ITEMS_PER_OP` of both together.
const trashDocs = z
  .array(z.string().regex(ARTIFACT_ID))
  .min(1)
  .max(MAX_ITEMS_PER_OP)
  .refine((docs) => new Set(docs).size === docs.length, "none twice");
const trashItems = z
  .array(itemId)
  .max(MAX_ITEMS_PER_OP)
  .refine((items) => new Set(items).size === items.length, "none twice");
const someTrashed = (frame: { readonly items: readonly string[]; readonly docs?: readonly string[] | undefined }) => {
  const count = frame.items.length + (frame.docs?.length ?? 0);
  return count >= 1 && count <= MAX_ITEMS_PER_OP;
};
export const itemsTrashFrameSchema = z
  .strictObject({ type: z.literal("items_trash"), opId: z.string().min(1).max(64), items: trashItems, docs: trashDocs.exactOptional() })
  .refine(someTrashed, { message: "1 to 500 items and documents together" });
export const itemsRestoreFrameSchema = z
  .strictObject({ type: z.literal("items_restore"), opId: z.string().min(1).max(64), items: trashItems, docs: trashDocs.exactOptional() })
  .refine(someTrashed, { message: "1 to 500 items and documents together" });
export const trashEmptyFrameSchema = z.strictObject({
  type: z.literal("trash_empty"),
  opId: z.string().min(1).max(64),
  locked: z.literal(true).exactOptional(),
});
// A device asks for the person's storage (rule 780). The answer is one `usage`.
export const usageGetFrameSchema = z.strictObject({ type: z.literal("usage_get"), requestId: z.string().min(1).max(64) });

// A file kept or changed, to every connection of the person with keys (rule 771), and one gone (rule 778).
export const fileFrameSchema = z.strictObject({ type: z.literal("file"), file: fileRefSchema });
export const fileGoneFrameSchema = z.strictObject({ type: z.literal("file_gone"), id: fileId });
/** A folder as a client holds it (capability `drive_folders`): the node with how many items it holds directly. */
export const folderRefSchema = z.strictObject({
  id: folderId,
  name: z.string().refine(isFileName, "1 to 255 code points, one line, no slash, no white space at either end"),
  parent: folderId.exactOptional(),
  at: z.string().regex(ISO_TIME),
  changed: z.string().regex(ISO_TIME),
  count: z.int().min(0),
  // With the capability `drive_trash`: when it was moved to Trash (ms), on a trash root only.
  trashed: z.int().min(0).exactOptional(),
});
export type FolderRef = z.infer<typeof folderRefSchema>;
/** A folder node in the tree a first page carries: the id, the name and the parent. */
// In the answer to a list of Trash (capability `drive_trash`) the node also carries `trashed` and the folder's `count`.
export const folderNodeSchema = folderRefSchema.pick({ id: true, name: true, parent: true, trashed: true, count: true }).partial({ count: true });
export type FolderNode = z.infer<typeof folderNodeSchema>;
export const folderFrameSchema = z.strictObject({ type: z.literal("folder"), ...folderRefSchema.shape });
export const folderGoneFrameSchema = z.strictObject({ type: z.literal("folder_gone"), id: folderId });
export const filesPageFrameSchema = z
  .strictObject({
    type: z.literal("files_page"),
    requestId: z.string().min(1).max(64),
    files: z.array(fileRefSchema).max(MAX_FILES_PAGE),
    // With `drive_folders`, on the first page of a list: folder nodes of the person that fit the page; the rest follow as `folder` frames.
    folders: z.array(folderNodeSchema).max(MAX_FILES_PAGE_FOLDERS).exactOptional(),
    // With `doc_trash`, on the first page of a list of Trash: the documents and pictures in Trash that fit the page, each carrying `trashed`, newest trashed first; the rest
    // follow as `artifact` frames carrying `trashed`.
    docs: z.array(artifactRefSchema).max(MAX_FILES_PAGE_FOLDERS).exactOptional(),
    next: fileCursor.exactOptional(),
    code: z.enum(fileCodes).exactOptional(),
  })
  .refine((page) => new Set(page.files.map((file) => file.id)).size === page.files.length, { message: "no file twice" })
  .refine((page) => page.code === undefined || (page.files.length === 0 && page.next === undefined && page.folders === undefined && page.docs === undefined), {
    message: "a code and nothing else",
  });
// One part of a file's bytes (rule 777): `part` from 1 to `parts`, `data` base64url of at most `FILE_PART_BYTES`; or a code and nothing else.
export const fileBodyFrameSchema = z
  .strictObject({
    type: z.literal("file_body"),
    requestId: z.string().min(1).max(64),
    id: fileId,
    part: z.int().min(1).exactOptional(),
    parts: z
      .int()
      .min(1)
      .max(Math.ceil(MAX_FILE_BYTES / FILE_PART_BYTES))
      .exactOptional(),
    data: z
      .string()
      .max(Math.ceil((FILE_PART_BYTES * 4) / 3))
      .regex(/^[A-Za-z0-9_-]*$/)
      .exactOptional(),
    code: z.enum(fileCodes).exactOptional(),
  })
  .refine(
    (body) =>
      body.code === undefined
        ? body.part !== undefined && body.parts !== undefined && body.data !== undefined && body.part <= body.parts
        : body.part === undefined && body.parts === undefined && body.data === undefined,
    { message: "a part with its data, or a code and nothing else" },
  );
// With the capability `drive_big_files`: after each piece of an upload is sealed and stored, `stored` bytes of it are kept; a device keeps at most `UPLOAD_CREDIT_BYTES` sent beyond it.
export const filePutAckFrameSchema = z.strictObject({
  type: z.literal("file_put_ack"),
  opId: z.string().min(1).max(64),
  stored: z.int().min(0).max(MAX_DRIVE_FILE_BYTES),
});
export const filesResultFrameSchema = z
  .strictObject({
    type: z.literal("files_result"),
    opId: z.string().min(1).max(64),
    outcome: z.enum(fileOutcomes),
    code: z.enum([...fileCodes, ...driveFolderCodes]).exactOptional(),
    // With `drive_folders`, on done: the id of the file or folder made, and the name it was given (a clash gets " (2)").
    id: itemId.exactOptional(),
    name: z.string().refine(isFileName).exactOptional(),
  })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" })
  .refine((result) => result.outcome === "done" || (result.id === undefined && result.name === undefined), { message: "an id and a name only with done" });
/** Storage kept past the plan (rule 780, capability `storage_overage`): the bytes past it, what they cost a month, the Sparks balance that pays for them, and whether a save that grows storage waits now. */
export const storageOverageSchema = z.strictObject({
  bytes: z.int().min(1),
  monthly: z.int().min(0),
  balance: z.int().min(0),
  held: z.boolean(),
});
export const usageFrameSchema = z
  .strictObject({
    type: z.literal("usage"),
    requestId: z.string().min(1).max(64),
    used: z.int().min(0).exactOptional(),
    limit: z.int().min(1).exactOptional(),
    // Once a computer's Sylo's own store, beside `used`; no server sends it now, as a computer's Sylo counts its store in `used` (rule 956).
    local: z.int().min(0).exactOptional(),
    // From a connection of minor 231 or more (rule 780): the five parts of `used` in the bar's order, adding up to it, and a line for each app that keeps something.
    parts: z.array(drivePartSchema).exactOptional(),
    apps: z.array(driveAppUsageSchema).max(MAX_USAGE_APPS).exactOptional(),
    // From the same minor: where the room comes from, when the Drive has more than the one place (the volumes of the Drive).
    places: z.array(drivePlaceSchema).max(MAX_USAGE_PLACES).exactOptional(),
    // From a connection that speaks `drive_trash`: the bytes of what is in Trash (plain and locked, subtrees included). Part of `used` and of its classes, not a part of its own.
    trash: z.int().min(0).exactOptional(),
    // From a connection that speaks `storage_overage`, and only while the person keeps more than the plan gives (rule 780).
    overage: storageOverageSchema.exactOptional(),
    // From a connection that speaks `docs_in_drive`, and only while the person's documents and pictures are held in the Drive alone (rule 430, change `docs_in_drive`).
    docsInDrive: z.literal(true).exactOptional(),
    code: z.enum(fileCodes).exactOptional(),
  })
  .refine((usage) => (usage.code === undefined) === (usage.used !== undefined && usage.limit !== undefined), { message: "used and limit, or a code" })
  .refine((usage) => usage.local === undefined || usage.used !== undefined, { message: "local only with used" })
  .refine((usage) => usage.trash === undefined || (usage.used !== undefined && usage.trash <= usage.used), { message: "trash is part of used" })
  .refine((usage) => usage.parts === undefined || (usage.used !== undefined && inBarOrder(usage.parts) && partsTotal(usage.parts) === usage.used), {
    message: "parts in the bar's order, adding up to used",
  })
  .refine((usage) => usage.apps === undefined || usage.parts !== undefined, { message: "apps only with parts" })
  .refine((usage) => usage.places === undefined || usage.used !== undefined, { message: "places only with used" })
  .refine((usage) => usage.overage === undefined || usage.used !== undefined, { message: "overage only with used" })
  .refine((usage) => usage.docsInDrive === undefined || usage.used !== undefined, { message: "docsInDrive only with used" });

export type FilesListFrame = z.infer<typeof filesListFrameSchema>;
export type FileGetFrame = z.infer<typeof fileGetFrameSchema>;
export type FileDeleteFrame = z.infer<typeof fileDeleteFrameSchema>;
export type AppFilesKeepFrame = z.infer<typeof appFilesKeepFrameSchema>;
export type AppClearFrame = z.infer<typeof appClearFrameSchema>;
export type FileCopyFrame = z.infer<typeof fileCopyFrameSchema>;
export type FilePutFrame = z.infer<typeof filePutFrameSchema>;
export type FolderMakeFrame = z.infer<typeof folderMakeFrameSchema>;
export type ItemsMoveFrame = z.infer<typeof itemsMoveFrameSchema>;
export type ItemRenameFrame = z.infer<typeof itemRenameFrameSchema>;
export type ItemsDeleteFrame = z.infer<typeof itemsDeleteFrameSchema>;
export type ItemsTrashFrame = z.infer<typeof itemsTrashFrameSchema>;
export type ItemsRestoreFrame = z.infer<typeof itemsRestoreFrameSchema>;
export type TrashEmptyFrame = z.infer<typeof trashEmptyFrameSchema>;
export type FolderFrame = z.infer<typeof folderFrameSchema>;
export type FolderGoneFrame = z.infer<typeof folderGoneFrameSchema>;
export type UsageGetFrame = z.infer<typeof usageGetFrameSchema>;
export type FileFrame = z.infer<typeof fileFrameSchema>;
export type FileGoneFrame = z.infer<typeof fileGoneFrameSchema>;
export type FilesPageFrame = z.infer<typeof filesPageFrameSchema>;
export type FileBodyFrame = z.infer<typeof fileBodyFrameSchema>;
export type FilePutAckFrame = z.infer<typeof filePutAckFrameSchema>;
export type FilesResultFrame = z.infer<typeof filesResultFrameSchema>;
export type UsageFrame = z.infer<typeof usageFrameSchema>;
export type StorageOverage = z.infer<typeof storageOverageSchema>;

/** The client's file frames and the server's, by type, which the codec and `typeMinors` register. */
export const FILES_CLIENT_TYPES = [
  "files_list",
  "file_get",
  "file_delete",
  "usage_get",
  "app_files_keep",
  "app_clear",
  "file_copy",
  "file_put",
  "folder_make",
  "items_move",
  "item_rename",
  "items_delete",
  "items_trash",
  "items_restore",
  "trash_empty",
] as const;
export const FILES_SERVER_TYPES = ["file", "file_gone", "files_page", "file_body", "file_put_ack", "files_result", "usage", "folder", "folder_gone"] as const;
