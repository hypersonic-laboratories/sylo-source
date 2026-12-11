// A folder's record (client protocol, change `drive_folders`): one node of the person's Drive tree, sealed under `files` as a record of the kind `folder`, the folder's
// id its record id. Its name, its parent and its times are inside the seal; the backend and the object's rows hold only the kind, the id, the version, the size and the time.
import { FOLDER_ID, type FolderRecord, fileNameOf, folderRecordSchema } from "@sylo/protocol/client/files";
import { drawId } from "../ids.ts";
import type { RecordContext } from "../sealed-store.ts";

/** The kind of a folder's record: a fixed word, never content (backend API spec, rule 30). */
export const FOLDER_KIND = "folder";

export type { FolderRecord };

const encoder = new TextEncoder();

/** A new folder id: `d` and 21 characters of base64url. */
export function newFolderId(): string {
  return `d${drawId().slice(0, 21)}`;
}

/** Whether `id` is a folder's id. */
export function isFolderId(id: string): boolean {
  return FOLDER_ID.test(id);
}

/** A record's context (backend API spec, rule 32): the folder's id is its record's id. */
export function folderContext(id: string, version: number): RecordContext {
  return { use: "record", scope: "files", kind: FOLDER_KIND, id, version };
}

export function encodeFolderRecord(record: FolderRecord): Uint8Array {
  return encoder.encode(JSON.stringify(folderRecordSchema.parse(record)));
}

/** The record a plaintext holds, or undefined for one that doesn't read as version 1. */
export function decodeFolderRecord(bytes: Uint8Array): FolderRecord | undefined {
  try {
    const parsed = folderRecordSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** A name a folder may be called, as a file's is cleaned; undefined when nothing is left. */
export function folderNameOf(text: string): string | undefined {
  return fileNameOf(text);
}
