// A file's record (client protocol, rule 768): what one file of the person's Files is, sealed under `files` as a record of the kind `file`, the
// file's id its record id. Its bytes are blobs beside it, sealed under `files` in pieces of at most `FILE_PIECE_BYTES`, and the words read from
// it one blob more; the record names them all (backend API spec, rule 48), so a reader takes their scope from it, never from a blob.
import type { FileEntry, FileSource } from "@sylo/cli/context";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { FILE_ID, FILE_PIECE_BYTES, type FileRecord, type FileRef, fileRecordSchema, fileRefSchema, isFilePath } from "@sylo/protocol/client/files";
import { thumbKindOf } from "@sylo/protocol/client/library-thumbs";
import { appSealedBound } from "../hub-apps/app-seal.ts";
import type { BlobContext, RecordContext } from "../sealed-store.ts";

/** The kind of a file's record: a fixed word, never content (backend API spec, rule 30). */
export const FILE_KIND = "file";
const encoder = new TextEncoder();

/** A record's context (backend API spec, rule 32): the file's id is its record's id. */
export function fileContext(id: string, version: number): RecordContext {
  return { use: "record", scope: "files", kind: FILE_KIND, id, version };
}

/** A piece's, the words' or the thumbnail's blob context (backend API spec, rule 47). */
export function fileBlobContext(id: string): BlobContext {
  return { use: "blob", scope: "files", id };
}

/** A full chunk of plaintext in a sealed envelope, and the tag each chunk carries (crypto core, `object.rs`, backend API spec rule 39). */
const SEAL_CHUNK_BYTES = 65_536;
const SEAL_TAG_BYTES = 16;
/** What an envelope holds beside its chunks: its header, measured at 245 bytes for a file's blob or record, with room for a longer context. */
const SEAL_HEADER_BYTES = 512;

/**
 * The most an envelope of `plaintext` bytes takes in the backend's count (a sealed blob or a sealed record): the plaintext, the header and a tag for each chunk.
 * One bound for what a save asks for before it seals, so the room it asks for is what it then takes, never less. A Hub app's own file, sealed under the app's folder key inside
 * the envelope (`hub-apps/app-seal.ts`), takes its inner header and tags too (`appSealed`).
 */
export function sealedBound(plaintext: number, appSealed = false): number {
  const inner = appSealed ? appSealedBound(plaintext) : plaintext;
  return inner + SEAL_HEADER_BYTES + SEAL_TAG_BYTES * Math.max(1, Math.ceil(inner / SEAL_CHUNK_BYTES));
}

/**
 * The most a chat attachment's copy takes in the Drive once it is saved (rule 1010): each of its pieces and its words sealed as blobs of their own, a preview as one more,
 * and the sealed record that names them (its name at six bytes a character at worst, a piece's id and a few fixed fields). `main`, `words` and `preview` are byte
 * counts. What a save to the Drive asks for is this, and its own sum in `#store` is taken from the record it then writes.
 */
export function copyBound(input: { readonly main: number; readonly words: number; readonly preview: number; readonly name: string }): number {
  const whole = Math.floor(input.main / FILE_PIECE_BYTES);
  const rest = input.main - whole * FILE_PIECE_BYTES;
  const pieces = whole + (rest > 0 || whole === 0 ? 1 : 0);
  const blobs = whole * sealedBound(FILE_PIECE_BYTES) + (rest > 0 || whole === 0 ? sealedBound(rest) : 0);
  const words = input.words > 0 ? sealedBound(input.words) : 0;
  const preview = input.preview > 0 ? sealedBound(input.preview) : 0;
  const extra = (input.words > 0 ? 1 : 0) + (input.preview > 0 ? 1 : 0);
  return blobs + words + preview + sealedBound(RECORD_FIXED_BYTES + 6 * input.name.length + RECORD_BLOB_BYTES * (pieces + extra));
}
/** What a record holds beside its name and its blobs' ids, and the most a blob's id takes in it. */
const RECORD_FIXED_BYTES = 1024;
const RECORD_BLOB_BYTES = 64;

export function encodeFileRecord(record: FileRecord): Uint8Array {
  return encoder.encode(JSON.stringify(fileRecordSchema.parse(record)));
}

/** The record a plaintext holds, or undefined for one that doesn't read as version 1. */
export function decodeFileRecord(bytes: Uint8Array): FileRecord | undefined {
  try {
    const parsed = fileRecordSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `id` is a file's id. */
export function isFileId(id: string): boolean {
  return FILE_ID.test(id);
}

/** A file as commands reach it. `path` is the folder's path from the tree (a version 2 record names its folder by id); a version 1 record's own is used without it. */
export function entryOf(id: string, record: FileRecord, waiting: boolean, path?: string): FileEntry {
  const where = path ?? record.path;
  return {
    id,
    name: record.name,
    media: record.media,
    size: record.size,
    sha256: decodeBase64url(record.sha256) ?? new Uint8Array(32),
    ...(where === undefined || where === "" ? {} : { path: where }),
    source: record.source as FileSource,
    at: record.at,
    waiting,
    words: record.words !== undefined,
  };
}

/** What a row says about whose a file is: the work it sits in, the app it counts as, the app a person's copy came from. */
export interface RefTags {
  readonly work: string | undefined;
  readonly app: string | undefined;
  readonly fromApp: string | undefined;
}

/** Where the tree puts a file, as a device is told it: the folder's id and its path (left out past a `FileRef`'s 255 code points, so an old client shows it at the top). */
export interface Place {
  readonly folder: string | undefined;
  readonly path: string | undefined;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** The path a reference carries: the record's own, or the tree's when it fits a `FileRef`'s 255 code points. */
function refPath(record: FileRecord, place: Place | undefined): string | undefined {
  if (place === undefined) {
    return record.path;
  }
  return place.path !== undefined && isFilePath(place.path) ? place.path : undefined;
}

/** The reference a file carries to its stored thumbnail (rule 1002), with a video's length when the thumbnail has one (capability `drive_media`). */
function thumbRef(thumb: NonNullable<FileRecord["thumb"]>): NonNullable<FileRef["thumb"]> {
  return { of: thumb.of, r: thumb.r, kind: thumbKindOf(thumb.mime), size: thumb.bytes, ...(thumb.ms === undefined ? {} : { ms: thumb.ms }) };
}

/** A file as a device holds it (rule 770). `row` adds whose it is (the cap `app_folders` lowers that away for an older client); `place` is where the tree puts it (`drive_folders`). */
export function refOf(id: string, record: FileRecord, waiting: boolean, row?: RefTags, place?: Place): FileRef {
  const folder = row?.work?.startsWith("app:") === true;
  const path = refPath(record, place);
  return fileRefSchema.parse({
    id,
    ...(row?.app === undefined ? {} : { app: row.app }),
    ...(folder ? { appFolder: true } : {}),
    ...(row?.fromApp === undefined ? {} : { fromApp: row.fromApp }),
    name: record.name,
    media: record.media,
    size: record.size,
    sha256: record.sha256,
    ...(path === undefined ? {} : { path }),
    ...(place?.folder === undefined ? {} : { folder: place.folder }),
    ...(place === undefined || record.v === 1 ? {} : { changed: iso(record.changed ?? record.at) }),
    ...(record.device === undefined ? {} : { device: record.device }),
    ...(record.w === undefined ? {} : { w: record.w }),
    ...(record.h === undefined ? {} : { h: record.h }),
    ...(record.taken === undefined ? {} : { taken: iso(record.taken) }),
    ...(record.pages === undefined ? {} : { pages: record.pages }),
    ...(record.trashed === undefined ? {} : { trashed: record.trashed.at }),
    source: record.source,
    at: new Date(record.at).toISOString(),
    waiting,
    words: record.words !== undefined,
    ...(record.thumb === undefined ? {} : { thumb: thumbRef(record.thumb) }),
  });
}

/** SHA-256 of `bytes`, as a record holds it. */
export async function sha256Of(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
}

export function sha256Text(digest: Uint8Array): string {
  return encodeBase64url(digest);
}
