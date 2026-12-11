// From sylo3-rs app/src/features/preview/fetchFile.ts:406-470 and cachePolicy.ts:4 @ fe58b765 (one ask per file, an LRU of whole files), over this app's seal
/**
 * Pictures and files of a session: one ask per file (`remote_blob`, binary parts the transport joins), and a sealed copy on the disk so the same picture is not
 * asked for twice. Each file is sealed with the device's keys under the slot `remote-file:<sha>`: the bytes on the disk are an envelope, never the picture.
 * At most `MAX_FILES` files and `MAX_BYTES` bytes are kept, the least recently used going first; the web keeps none beyond the page.
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import type { CacheSealer } from "@/core/cache/sealed-cache";
import type { BodyState } from "@/features/chat/attachments/body-store";
import type { PictureSource } from "@/features/chat/attachments/picture-source";

import { hold } from "../file-source";
import type { Held } from "../held";
import type { Att } from "./rows";
import type { Transport } from "./transport";
import type { BlobRef, WatchKey } from "./wire";

/** RS's file cache bounds (`cachePolicy.ts`). */
export const MAX_BYTES = 200 * 1024 * 1024;
export const MAX_FILES = 120;
/** Pictures decoded and held in memory in one open thread. */
export const KEEP = 40;

/** Where sealed files lie: a folder of the app's own on a phone. */
export interface BlobDisk {
  read(name: string): Uint8Array | undefined;
  write(name: string, bytes: Uint8Array): boolean;
  remove(name: string): void;
  /** Every file kept, with its size and when it was last used (ms). */
  list(): { name: string; bytes: number; at: number }[];
  touch(name: string, at: number): void;
}

export interface BlobStore {
  get(sha: string): Uint8Array | undefined;
  put(sha: string, bytes: Uint8Array): boolean;
  clear(): void;
}

const NAME = /[^A-Za-z0-9_-]/g;
const fileOf = (sha: string): string => `${sha.replace(NAME, "_").slice(0, 80)}.sealed`;

/** The sealed store over a disk: what is written is an envelope, whole, and only this device's keys open it. */
export function sealedBlobStore(disk: BlobDisk, sealer: CacheSealer, now: () => number = Date.now): BlobStore {
  const slot = (sha: string) => `remote-file:${sha.replace(NAME, "_").slice(0, 80)}`;
  const evict = (extra: number): void => {
    const all = disk.list().sort((a, b) => a.at - b.at);
    let total = all.reduce((n, f) => n + f.bytes, 0) + extra;
    let count = all.length + 1;
    for (const f of all) {
      if (total <= MAX_BYTES && count <= MAX_FILES) break;
      disk.remove(f.name);
      total -= f.bytes;
      count -= 1;
    }
  };
  return {
    get: (sha) => {
      const name = fileOf(sha);
      const envelope = disk.read(name);
      if (envelope === undefined) return undefined;
      const bytes = sealer.open(slot(sha), envelope);
      if (bytes === undefined) {
        disk.remove(name);
        return undefined;
      }
      disk.touch(name, now());
      return bytes;
    },
    put: (sha, bytes) => {
      const envelope = sealer.seal(slot(sha), bytes);
      if (envelope === undefined || envelope.length > MAX_BYTES) return false;
      evict(envelope.length);
      return disk.write(fileOf(sha), envelope);
    },
    clear: () => {
      for (const f of disk.list()) disk.remove(f.name);
    },
  };
}

let store: BlobStore | undefined;
export const blobStore = (): BlobStore | undefined => store;
export function setBlobStore(next: BlobStore | undefined): void {
  store = next;
}

export type Fetched =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly mediaType?: string | undefined }
  | { readonly ok: false; readonly code: string; readonly detail?: string | undefined };

/**
 * What a sealed copy is kept under. A ref names a place in one session's transcript (`m.40.2.image`), the same words in every other session and on every
 * computer, so the name carries a digest of whose it is; the file name keeps only 80 characters, so the ref comes first.
 */
export function keptName(key: WatchKey, ref: BlobRef): string {
  const whole = `${key.hostId}/${key.session}/${key.task ?? ""}/${ref.id}`;
  // cyrb53: two 32-bit mixes, 53 bits kept; a name, never a secret
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < whole.length; i++) {
    const c = whole.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const digest = (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  return `${ref.id.replace(NAME, "_").slice(0, 40)}-${digest}`;
}

/** One file, whole: from the sealed copy when it is held, else one ask; the answer is kept sealed for the next time. */
export async function fetchBlob(
  transport: Transport,
  key: WatchKey,
  ref: BlobRef,
  progress?: (bytes: number, of: number | undefined) => void,
): Promise<Fetched> {
  const sha = keptName(key, ref);
  const kept = store?.get(sha);
  if (kept !== undefined) return { ok: true, bytes: kept };
  const got = await transport.blob(key, ref, progress);
  if (!got.ok) return got;
  store?.put(sha, got.bytes);
  return got;
}

const LOADING: BodyState = { status: "loading" };
const GONE: BodyState = { status: "gone" };
const FAILED: BodyState = { status: "failed" };
const NO_PREVIEW: BodyState = { status: "unavailable" };

/** What a refusal means for a tile: gone for good, unable to show, or a failure that may pass (the tile offers a tap). */
export function stateOfCode(code: string): BodyState {
  if (code === "not_found") return GONE;
  if (code === "not_previewable" || code === "not_allowed" || code === "unsupported" || code === "outside_folders") return NO_PREVIEW;
  return FAILED;
}

/** The id a block's picture is shown under (`tp:` is the prefix the chat's tiles read from the thread's source). */
export const idOfAtt = (att: Att, rowId: string, n: number): string => `tp:${rowId.replace(NAME, "_").slice(-48)}_${n}`;

/** The reference a tile draws from, for a picture or file on a row. */
export function refOfAtt(att: Att, rowId: string, n: number): AttachmentRef {
  const kind = att.contentType?.startsWith("image/") ? "image" : "file";
  return {
    id: idOfAtt(att, rowId, n),
    kind,
    name: att.name.slice(0, 120) || "Attachment",
    mime: att.contentType ?? "application/octet-stream",
    size: Math.max(1, att.bytes ?? 1),
  };
}

export interface BlobPictures extends PictureSource {
  /** Tells the source what an id names: the row's att, so `want` knows what to ask for. */
  note(ref: AttachmentRef, att: Att): void;
  dispose(): void;
}

/** The pictures of one open thread, as the chat's tiles read them: inline ones at once, the rest by one ask each as their tile comes on screen. */
export function createBlobPictures(transport: Transport | undefined, key: WatchKey | undefined): BlobPictures {
  const states = new Map<string, BodyState>();
  const atts = new Map<string, Att>();
  const held = new Map<string, Held>();
  const shown = new Map<string, number>();
  const listeners = new Set<() => void>();
  let disposed = false;
  const set = (id: string, state: BodyState) => {
    states.set(id, state);
    for (const l of [...listeners]) l();
  };
  const settle = async (id: string, att: Att, name: string): Promise<void> => {
    if (att.uri !== undefined) return set(id, { status: "ready", uri: att.uri });
    if (att.ref === undefined || transport === undefined || key === undefined) return set(id, NO_PREVIEW);
    set(id, LOADING);
    const got = await fetchBlob(transport, key, att.ref);
    if (disposed) return;
    if (!got.ok) return set(id, stateOfCode(got.code));
    try {
      const h = await hold(got.bytes, name, att.contentType ?? got.mediaType ?? "application/octet-stream");
      if (disposed) return h.release();
      held.set(id, h);
      // the oldest decoded pictures go first, never one a tile still shows
      for (const [old, h2] of held) {
        if (held.size <= KEEP) break;
        if ((shown.get(old) ?? 0) > 0) continue;
        h2.release();
        held.delete(old);
        states.delete(old);
      }
      set(id, { status: "ready", uri: h.uri });
    } catch {
      set(id, FAILED);
    }
  };
  return {
    note: (ref, att) => {
      atts.set(ref.id, att);
    },
    view: (ref) => {
      const kept = states.get(ref.id);
      if (kept !== undefined) return kept;
      const uri = atts.get(ref.id)?.uri;
      if (uri === undefined) return LOADING;
      // one object per picture: a snapshot that is a new object on every read loops the tile's subscription
      const ready: BodyState = { status: "ready", uri };
      states.set(ref.id, ready);
      return ready;
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    want: (ref) => {
      shown.set(ref.id, (shown.get(ref.id) ?? 0) + 1);
      const att = atts.get(ref.id);
      if (att !== undefined && !states.has(ref.id)) void settle(ref.id, att, ref.name);
      return () => shown.set(ref.id, Math.max(0, (shown.get(ref.id) ?? 1) - 1));
    },
    retry: (ref) => {
      const att = atts.get(ref.id);
      if (att !== undefined) {
        states.delete(ref.id);
        void settle(ref.id, att, ref.name);
      }
    },
    dispose: () => {
      disposed = true;
      for (const h of held.values()) h.release();
      held.clear();
      listeners.clear();
    },
  };
}
