// Where the person's pod bundles are kept (client protocol rule 1087; commands spec rule 242): one registry record and the files of each bundle, all sealed to `core` in values of
// the Durable Object's own storage, as the person's other sealed records are (`remote-marks.ts`): opened only under a key, never in the outbox, so the backend holds none.
// A Sylo with no sealer (local development) keeps them in the clear. A bundle's files are packed into one byte string and cut into chunks of at most 128 KiB, each sealed
// under a context that names the file set and the chunk, so a chunk cannot be moved to another place. Logs say counts, sizes and codes, never a title, an id or a path.
import type { PodItem, UpdateAdd } from "@sylo/protocol/client/pod-bundles";
import { type RecordContext, SealedStoreLocked, type Sealer, wantsKey } from "../sealed-store.ts";

export const REGISTRY_KEY = "podb.reg";
export const GRANTS_KEY = "podb.grants";
const FILES_PREFIX = "podb.f.";

/** The plaintext of one sealed chunk: at most 128 KiB (spec 2.2). */
export const CHUNK_BYTES = 128 * 1024;

/** The Durable Object's key-value storage as this store uses it. */
export interface PodKv {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): boolean;
  list(options: { readonly prefix: string }): Iterable<[string, unknown]>;
}

/** Where an item came from, as the registry keeps it (spec 2.2). */
export type KeptSource =
  | { readonly from: "made" }
  | { readonly from: "github"; readonly url: string; readonly ref?: string }
  | { readonly from: "url"; readonly url: string }
  | { readonly from: "file"; readonly name: string }
  /** `zip` is the hash of the zip it came from, so a withdrawal of that zip is told from one of another version (absent on an item installed before it was kept). */
  | { readonly from: "hub"; readonly entry: string; readonly zip?: string };

/** Another version of an app whose files are kept beside the installed one: the one to go back to, or the newer one that waits for the person's OK. */
export interface KeptVersion {
  readonly version: number;
  readonly hash: string;
  readonly title: string;
  readonly subtitle: string;
  readonly chunks: number;
  readonly bytes: number;
}

/** An item of the registry as kept: the item, its source, and the chunks its files are in. */
export interface KeptItem {
  readonly kind: PodItem["kind"];
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly subtitle: string;
  readonly source: KeptSource;
  /** SHA-256 of the normalized bundle (the bundle standard, rule 33); also the name of its file set. */
  readonly hash: string;
  readonly installed: number;
  readonly updated: number;
  readonly outside: boolean;
  /** An app's place when it was installed. */
  readonly place?: "tab" | "sidebar" | "hidden";
  readonly chunks: number;
  readonly bytes: number;
  /** The version an update from the Hub replaced, kept so `sylo bundle back` can return to it: one only. */
  readonly previous?: KeptVersion;
  /** A newer version from the Hub that asks for more than the installed one allowed: stored and not run until the person's OK (`adds` is what it asks for). */
  readonly waiting?: KeptVersion & { readonly adds: readonly UpdateAdd[] };
  /** The version the person went back from: the Hub's updates leave it and every one below it alone. */
  readonly declined?: number;
  /** How the installed version came to be, when the Hub's update or a return put it there. */
  readonly moved?: { readonly how: "updated" | "back"; readonly from: number; readonly at: number };
}

export interface KeptDraft {
  readonly id: string;
  readonly kind: PodItem["kind"];
  readonly updated: number;
  readonly chunks: number;
  readonly bytes: number;
  /** Whether any file of it was written in work that had read outside content: it is then read as outside content once installed. */
  readonly outside: boolean;
}

/** The registry record (sealed): the items, the drafts, the soul that was in use before the last change, and the day's installs. */
export interface RegistryRecord {
  readonly v: 1;
  readonly items: readonly KeptItem[];
  readonly drafts: readonly KeptDraft[];
  /** The soul text in use before the last soul change; `null` is the default voice. Absent when no soul was ever changed. */
  readonly previousSoul?: { readonly text: string | null };
  /** The voice before the first soul this registry applied (`null` the default), kept so `use --id default` can always return to it. */
  readonly defaultSoul?: { readonly text: string | null };
  /** The soul item in use now, when its text is one this registry applied. */
  readonly soulInUse?: string;
  readonly installs?: { readonly day: string; readonly count: number };
  /** The built-in skills the person turned off: sorted, distinct, at most 64, each an id of the build when written. */
  readonly builtinOff?: readonly string[];
  /** The hash of the Hub index the Hub's updates last looked at in full: nothing is looked at again until a build carries another. */
  readonly hubSeen?: string;
}

/** The registry before any is kept. */
export function emptyRegistry(): RegistryRecord {
  return { v: 1, items: [], drafts: [] };
}

export interface PodStoreHost {
  readonly kv: PodKv;
  /** The object's keys; none for a plaintext Sylo, which keeps the registry in the clear. */
  readonly sealer: Sealer | undefined;
  readonly failed: (error: unknown) => void;
}

/** A refusal to read or write for want of keys. */
export class PodLocked extends Error {
  constructor(message = "pod bundles are sealed and no key is held", options?: ErrorOptions) {
    super(message, options);
    this.name = "PodLocked";
  }
}

/** A registry or a file set that is kept and will not open under the keys held (a damaged value): left as it is, never written over. */
export class PodUnreadable extends Error {
  constructor(message = "a pod bundle value does not open", options?: ErrorOptions) {
    super(message, options);
    this.name = "PodUnreadable";
  }
}

const registryContext = (id: string): RecordContext => ({ use: "record", scope: "core", kind: "pod-registry", id, version: 1 });
const bundleContext = (id: string): RecordContext => ({ use: "record", scope: "core", kind: "pod-bundle", id, version: 1 });
const grantsContext = (id: string): RecordContext => ({ use: "record", scope: "core", kind: "pod-grants", id, version: 1 });

/** The files of a bundle as one byte string: for each file, its path's length, the path, its size and its bytes (lengths in 4 bytes, big-endian). */
export function pack(files: Readonly<Record<string, Uint8Array>>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const path of Object.keys(files).sort()) {
    const name = new TextEncoder().encode(path);
    const bytes = files[path] as Uint8Array;
    const head = new Uint8Array(4 + name.length + 4);
    const view = new DataView(head.buffer);
    view.setUint32(0, name.length);
    head.set(name, 4);
    view.setUint32(4 + name.length, bytes.length);
    parts.push(head, bytes);
  }
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** The files a packed byte string holds; undefined if it is cut short or its lengths run past it. */
export function unpack(packed: Uint8Array): Record<string, Uint8Array> | undefined {
  const files: Record<string, Uint8Array> = {};
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  let at = 0;
  while (at < packed.length) {
    if (at + 4 > packed.length) {
      return undefined;
    }
    const nameLength = view.getUint32(at);
    at += 4;
    if (at + nameLength + 4 > packed.length) {
      return undefined;
    }
    const path = new TextDecoder().decode(packed.subarray(at, at + nameLength));
    at += nameLength;
    const size = view.getUint32(at);
    at += 4;
    if (at + size > packed.length) {
      return undefined;
    }
    files[path] = packed.slice(at, at + size);
    at += size;
  }
  return files;
}

function bytesOf(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  return value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

/** Whether `held` is byte for byte `kept` (a copy: the storage may reuse the buffer it handed out). */
function sameBytes(kept: Uint8Array, held: unknown): boolean {
  if (!(held instanceof ArrayBuffer || ArrayBuffer.isView(held))) {
    return false;
  }
  const now = bytesOf(held);
  return now.length === kept.length && now.every((byte, at) => byte === kept[at]);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const each of Object.values(value)) {
      deepFreeze(each);
    }
  }
  return value;
}

export class PodStore {
  readonly #host: PodStoreHost;

  /**
   * The registry as last opened, with the sealed bytes it opened from. Held only in this object's memory: never written, dropped when the keys change and on every write here, and
   * handed out frozen. The bytes are compared whole before it is used, so a value changed behind this store's back is opened again.
   */
  #opened: { readonly sealed: Uint8Array; readonly record: RegistryRecord } | undefined;

  constructor(host: PodStoreHost) {
    this.#host = host;
    host.sealer?.onKeysChanged?.(() => {
      this.#opened = undefined;
    });
  }

  /** The registry; the empty one before any is kept. Throws `PodLocked` while the keys cannot open it, `PodUnreadable` for a value that never will. */
  registry(): RegistryRecord {
    const held = this.#host.kv.get(REGISTRY_KEY);
    if (held === undefined) {
      this.#opened = undefined;
      return emptyRegistry();
    }
    if (this.#opened !== undefined && sameBytes(this.#opened.sealed, held)) {
      return this.#opened.record;
    }
    this.#opened = undefined;
    const text = new TextDecoder().decode(this.#open(registryContext("set"), held));
    try {
      const record = JSON.parse(text) as RegistryRecord;
      if (record.v === 1 && Array.isArray(record.items) && Array.isArray(record.drafts)) {
        // Without a sealer there is nothing costly to open and the bytes are the plaintext: nothing is held. Without a key-change signal a held record could outlive its keys.
        const sealer = this.#host.sealer;
        if (sealer?.onKeysChanged !== undefined && (held instanceof ArrayBuffer || ArrayBuffer.isView(held))) {
          this.#opened = { sealed: bytesOf(held).slice(), record: deepFreeze(record) };
        }
        return record;
      }
    } catch {
      // not JSON: unreadable below
    }
    throw new PodUnreadable();
  }

  /** Keeps the registry. Throws `PodLocked` without keys. */
  keepRegistry(record: RegistryRecord): void {
    this.#opened = undefined;
    this.#host.kv.put(REGISTRY_KEY, this.#seal(registryContext("set"), new TextEncoder().encode(JSON.stringify(record))));
  }

  /** The grants record: the capabilities the person allowed each app (`pod-bundles/grants.ts`); the empty one before any is kept. Throws as `registry` does. */
  grants(): unknown {
    const held = this.#host.kv.get(GRANTS_KEY);
    if (held === undefined) {
      return undefined;
    }
    try {
      return JSON.parse(new TextDecoder().decode(this.#open(grantsContext("set"), held)));
    } catch (error) {
      if (error instanceof PodLocked || error instanceof PodUnreadable) {
        throw error;
      }
      throw new PodUnreadable("a pod grants record does not read", { cause: error });
    }
  }

  /** Keeps the grants record. Throws `PodLocked` without keys. */
  keepGrants(record: unknown): void {
    this.#host.kv.put(GRANTS_KEY, this.#seal(grantsContext("set"), new TextEncoder().encode(JSON.stringify(record))));
  }

  /** Keeps the files of a set under `ref` and says how many chunks they took and how many bytes they pack to. */
  putFiles(ref: string, files: Readonly<Record<string, Uint8Array>>): { readonly chunks: number; readonly bytes: number } {
    const packed = pack(files);
    const chunks = Math.max(1, Math.ceil(packed.length / CHUNK_BYTES));
    // Sealed first, then written, so a locked store leaves nothing half kept.
    const sealed: [string, unknown][] = [];
    for (let n = 0; n < chunks; n += 1) {
      const chunk = packed.subarray(n * CHUNK_BYTES, (n + 1) * CHUNK_BYTES);
      sealed.push([`${FILES_PREFIX}${ref}.${n}`, this.#seal(bundleContext(`${ref}.${n}`), chunk)]);
    }
    this.dropFiles(ref);
    for (const [key, value] of sealed) {
      this.#host.kv.put(key, value);
    }
    return { chunks, bytes: packed.length };
  }

  /** The files kept under `ref`; undefined when none are. Throws `PodLocked`, or `PodUnreadable` for a set that is damaged. */
  files(ref: string, chunks: number): Record<string, Uint8Array> | undefined {
    const parts: Uint8Array[] = [];
    for (let n = 0; n < chunks; n += 1) {
      const held = this.#host.kv.get(`${FILES_PREFIX}${ref}.${n}`);
      if (held === undefined) {
        return undefined;
      }
      parts.push(this.#open(bundleContext(`${ref}.${n}`), held));
    }
    const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.length;
    }
    const files = unpack(all);
    if (files === undefined) {
      throw new PodUnreadable();
    }
    return files;
  }

  /** Deletes every chunk kept under `ref`; true when there was any. */
  dropFiles(ref: string): boolean {
    let any = false;
    for (const [key] of [...this.#host.kv.list({ prefix: `${FILES_PREFIX}${ref}.` })]) {
      this.#host.kv.delete(key);
      any = true;
    }
    return any;
  }

  /** Every ref that has chunks kept, for sweeping what no record names. */
  refs(): string[] {
    const refs = new Set<string>();
    for (const [key] of this.#host.kv.list({ prefix: FILES_PREFIX })) {
      refs.add(key.slice(FILES_PREFIX.length).replace(/\.\d+$/u, ""));
    }
    return [...refs];
  }

  /** Drops everything kept: the registry and every chunk. */
  erase(): void {
    this.#opened = undefined;
    this.#host.kv.delete(REGISTRY_KEY);
    this.#host.kv.delete(GRANTS_KEY);
    for (const ref of this.refs()) {
      this.dropFiles(ref);
    }
  }

  #seal(context: RecordContext, plaintext: Uint8Array): unknown {
    const sealer = this.#host.sealer;
    if (sealer === undefined) {
      return plaintext;
    }
    try {
      return sealer.seal(context, plaintext);
    } catch (error) {
      if (error instanceof SealedStoreLocked || wantsKey(error)) {
        throw new PodLocked("pod bundles are sealed and no key is held", { cause: error });
      }
      throw error;
    }
  }

  #open(context: RecordContext, held: unknown): Uint8Array {
    if (!(held instanceof ArrayBuffer || ArrayBuffer.isView(held))) {
      throw new PodUnreadable();
    }
    const bytes = held instanceof ArrayBuffer ? new Uint8Array(held) : new Uint8Array(held.buffer, held.byteOffset, held.byteLength);
    const sealer = this.#host.sealer;
    if (sealer === undefined) {
      return bytes;
    }
    try {
      return sealer.open(context, bytes);
    } catch (error) {
      if (error instanceof SealedStoreLocked || wantsKey(error)) {
        throw new PodLocked("pod bundles are sealed and no key is held", { cause: error });
      }
      throw new PodUnreadable("a pod bundle value does not open", { cause: error });
    }
  }
}
