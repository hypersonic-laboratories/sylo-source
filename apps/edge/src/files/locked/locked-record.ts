// The Locked folder's records (client protocol, change `drive_locked`): the lock's public record, and the outer form of a locked item. Both are sealed under `files` like
// any record, so the backend sees records of the kinds it already knows and never learns which file is locked. The outer form names the lock and the blobs and nothing else:
// a locked item's name, place and details are in `locked.sealed`, which only a device holding the lock's secret, or an opening for one request, can read.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type LockedRecord, type LockInfoRecord, lockedRecordSchema, lockInfoRecordSchema } from "@sylo/protocol/client/drive-locked";
import type { RecordContext } from "../../sealed-store.ts";

/** The kind of the lock's public record, and its one id: fixed words, never content. */
export const LOCK_INFO_KIND = "lock-info";
export const LOCK_INFO_ID = "lockinfo";

const encoder = new TextEncoder();
/** The lock's record context: its id is `LOCK_INFO_ID`. */
export function lockInfoContext(version: number): RecordContext {
  return { use: "record", scope: "files", kind: LOCK_INFO_KIND, id: LOCK_INFO_ID, version };
}

/**
 * The context a locked item's inner record is sealed under. It never names a record version, so a device that rewrites `sealed` (a rename, a place) does not need to know which
 * version the object will write next; the item's id, the lock and the key id bind it all the same.
 */
export function lockedInnerContext(id: string): RecordContext {
  return { use: "record", scope: "files", kind: id.startsWith("d") ? "folder" : "file", id, version: 1 };
}

/** The context of what another desk keeps of a file in Locked (Music, a song's track), sealed under the item's key as its inner record is, and never taken for it. */
export function lockedBesideContext(id: string): RecordContext {
  return { use: "record", scope: "files", kind: "track", id, version: 1 };
}

export function encodeLockInfo(record: LockInfoRecord): Uint8Array {
  return encoder.encode(JSON.stringify(lockInfoRecordSchema.parse(record)));
}

export function encodeLocked(record: LockedRecord): Uint8Array {
  return encoder.encode(JSON.stringify(lockedRecordSchema.parse(record)));
}

function parsed<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, bytes: Uint8Array): T | undefined {
  try {
    const result = schema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export const decodeLockInfo = (bytes: Uint8Array): LockInfoRecord | undefined => parsed(lockInfoRecordSchema, bytes);
export const decodeLocked = (bytes: Uint8Array): LockedRecord | undefined => parsed(lockedRecordSchema, bytes);

export type { LockedRecord, LockInfoRecord };

export const textOf = (bytes: Uint8Array): string => encodeBase64url(bytes);

/** Bytes of base64url text, or undefined for text that isn't. */
export function bytesOf(text: string): Uint8Array | undefined {
  return decodeBase64url(text) ?? undefined;
}
