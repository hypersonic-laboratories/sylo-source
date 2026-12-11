// A Hub tool app's own saved items (`sylo.kv`; the apps spec, rules 17 and 18), sealed in the person's store. Each app's items live in at most 16 bucket records of
// kind `app-kv` in scope `core`, copied to the backend through the outbox: the bucket of a key is SHA-256 of the key modulo 16, a bucket's sealed plaintext holds
// `{ app, bucket, entries }`, and a record's id is 128 random bits that say nothing of the app or its keys. In the clear beside a record: its id, the app's id, the
// bucket, how many items it holds, its version and the bytes of its envelope, all numbers and ids, no key and no value. Plaintext is padded to whole steps.
//
// This file is the only writer of the kind. It keeps no index of keys, makes no id from a key, and logs nothing an app wrote. Everything here is synchronous
// once the bucket of each key is known (`bucketOf` is the one async step, a digest), so a commit and a wipe never interleave inside this store; the per-app order
// between the two across awaits is `kv.ts`'s.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type AppSeal, AppSealRefused, type ShredMode } from "./hub-apps/app-seal.ts";
import { type Log, logEvent } from "./log.ts";
import type { RecordContext, RecordCopies } from "./sealed-store.ts";
import type { SyloKeys } from "./sylo-keys.ts";

/** The kind of an app's saved-items record: a fixed word, never content (backend API spec, rule 30). */
export const APP_KV_KIND = "app-kv";
/** The tables this store writes, for the checks that read all of a Sylo's storage. */
export const APP_KV_TABLES = ["app_kv"] as const;

/** An app's items are spread over this many records. */
export const BUCKETS = 16;
/** A bucket's plaintext is padded to a whole number of this many bytes, so a length shows less. */
const PAD = 4096;
/** The first byte of a bucket written before the inner layer: `{`. */
const LEGACY_OPEN = 0x7b;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS app_kv (
    record TEXT PRIMARY KEY,
    app TEXT NOT NULL,
    bucket INTEGER NOT NULL CHECK (bucket >= 0 AND bucket < ${BUCKETS}),
    version INTEGER NOT NULL,
    n INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    UNIQUE (app, bucket)
  );
`;

export type AppKvKeys = Pick<SyloKeys, "holds" | "seal" | "open">;

export interface AppKvStoreHost {
  readonly storage: DurableObjectStorage;
  readonly keys: AppKvKeys;
  /**
   * The app seal, where this Sylo makes one (`hub-apps/app-seal.ts`): a bucket is then sealed under its app's folder key inside the envelope, and Clear, Remove and a withdrawal destroy that
   * key. None where it is not made: a bucket is written and read as before, and one that carries the inner layer is not served.
   */
  readonly appSeal?: AppSeal;
  /** Where the records are copied to the backend; none where this Sylo keeps no backend copies. */
  readonly copies?: RecordCopies;
  /** The outbox has something to send. */
  readonly sent: () => void;
  readonly log?: Log;
}

/** What an app's saved items come to: how many, and the bytes of their keys and values encoded. */
export interface KvStats {
  readonly keys: number;
  readonly bytes: number;
}

/** One change of a commit: the key, its bucket, and the value as JSON text, or none for a delete. */
export interface KvChange {
  readonly bucket: number;
  readonly value: string | undefined;
}

/** What the store answers a commit: it was applied (with the bytes of the envelopes it wrote), or the app's room did not hold it. */
export type KvApplied = { readonly outcome: "done"; readonly written: number } | { readonly outcome: "full" };

/** What a wipe does to the app's folder key, and when it may: not while another store still holds the app's rows, so none is left sealed under a key that is gone. */
export interface Shred {
  readonly mode: ShredMode;
  /** Whether rows of the app that this store does not keep still stand, read inside the wipe's transaction. */
  readonly held: () => boolean;
}

/** The keys are not held, or a record can't be read: nothing is served and nothing is written. */
export class KvUnavailable extends Error {
  constructor() {
    super("the saved items are not available");
    this.name = "KvUnavailable";
  }
}

const encoder = new TextEncoder();

/** The bucket a key falls in: SHA-256 of its UTF-8, the first four bytes as a number, modulo 16. */
export async function bucketOf(key: string): Promise<number> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(key)));
  const head = (((digest[0] ?? 0) << 24) | ((digest[1] ?? 0) << 16) | ((digest[2] ?? 0) << 8) | (digest[3] ?? 0)) >>> 0;
  return head % BUCKETS;
}

function paddedJson(value: unknown): Uint8Array {
  const json = encoder.encode(JSON.stringify(value));
  const padded = new Uint8Array(Math.max(1, Math.ceil(json.length / PAD)) * PAD).fill(0x20);
  padded.set(json);
  return padded;
}

function context(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: APP_KV_KIND, id: record, version };
}

function integer(value: SqlStorageValue | undefined): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TypeError("expected an integer column");
  }
  return value;
}

function text(value: SqlStorageValue | undefined): string {
  if (typeof value !== "string") {
    throw new TypeError("expected a text column");
  }
  return value;
}

function bytesOf(value: SqlStorageValue | undefined): Uint8Array {
  if (!(value instanceof ArrayBuffer)) {
    throw new TypeError("expected a blob column");
  }
  return new Uint8Array(value);
}

/**
 * The bytes one item adds to an app's total: its entry as the bucket's envelope encodes it, `[key,value]` in JSON with the comma before the next. The value is
 * itself JSON text, so its quotes and backslashes are escaped again there; counting the raw bytes would let a bucket seal to twice what the app's room says and
 * pass the backend's record limit.
 */
export function itemBytes(key: string, value: string): number {
  return encoder.encode(JSON.stringify([key, value])).length + 1;
}

type Items = Map<string, string>;

/** Puts `changes` onto the opened buckets, making a bucket that has none yet; answers the buckets they touched. */
function merged(opened: Map<number, Items>, changes: ReadonlyMap<string, KvChange>): Set<number> {
  const touched = new Set<number>();
  for (const [key, change] of changes) {
    const items = opened.get(change.bucket) ?? new Map<string, string>();
    opened.set(change.bucket, items);
    touched.add(change.bucket);
    if (change.value === undefined) {
      items.delete(key);
    } else {
      items.set(key, change.value);
    }
  }
  return touched;
}

function totals(opened: ReadonlyMap<number, Items>): KvStats {
  let keys = 0;
  let bytes = 0;
  for (const items of opened.values()) {
    for (const [key, value] of items) {
      keys += 1;
      bytes += itemBytes(key, value);
    }
  }
  return { keys, bytes };
}

export class SealedAppKv {
  readonly #host: AppKvStoreHost;
  readonly #sql: SqlStorage;
  readonly #log: Log;

  constructor(host: AppKvStoreHost) {
    this.#host = host;
    this.#sql = host.storage.sql;
    this.#log = host.log ?? logEvent;
    this.#sql.exec(SCHEMA);
  }

  /** Whether the keys that seal and open the records are held now. */
  ready(): boolean {
    return this.#host.keys.holds("core");
  }

  #need(): void {
    if (!this.ready()) {
      throw new KvUnavailable();
    }
  }

  // One bucket's items, opened. A record that is not the app's and the bucket's it sits under, or does not open, is not served.
  #open(row: Record<string, SqlStorageValue>, app: string): Items {
    const items = this.#read(row, app);
    if (items === undefined) {
      this.#log("hubapp.kv", { app, outcome: "unreadable" });
      throw new KvUnavailable();
    }
    return items;
  }

  // A bucket written before the inner layer is JSON (version 1): it starts with `{`, which the inner layer's header, a map, never does. Where the app seal is made, a version 1 bucket reads as it
  // always did and its next write is app-sealed; a bucket that carries the inner layer is opened under the loaded app's current key alone, whatever app its row or its bytes name.
  #plain(row: Record<string, SqlStorageValue>, app: string): { readonly bytes: Uint8Array; readonly version: 1 | 2 } | undefined {
    const ctx = context(text(row.record), integer(row.version));
    const outer = this.#host.keys.open(ctx, bytesOf(row.sealed));
    if (outer[0] === LEGACY_OPEN) {
      return { bytes: outer, version: 1 };
    }
    const seal = this.#host.appSeal;
    if (seal === undefined) {
      return undefined;
    }
    return { bytes: seal.open(app, ctx, outer), version: 2 };
  }

  #read(row: Record<string, SqlStorageValue>, app: string): Items | undefined {
    try {
      const plain = this.#plain(row, app);
      if (plain === undefined) {
        return undefined;
      }
      const held = JSON.parse(new TextDecoder().decode(plain.bytes)) as { v?: unknown; app?: unknown; bucket?: unknown; entries?: unknown };
      if (held.v !== plain.version || held.app !== app || held.bucket !== integer(row.bucket) || !Array.isArray(held.entries)) {
        return undefined;
      }
      const items: Items = new Map();
      for (const entry of held.entries as unknown[]) {
        if (!Array.isArray(entry) || typeof entry[0] !== "string" || typeof entry[1] !== "string") {
          return undefined;
        }
        items.set(entry[0], entry[1]);
      }
      return items;
    } catch (error) {
      if (error instanceof AppSealRefused) {
        this.#log("hubapp.seal", { app, outcome: error.code });
      }
      return undefined;
    }
  }

  #rows(app: string): Record<string, SqlStorageValue>[] {
    return this.#sql.exec("SELECT record, bucket, version, n, bytes, sealed FROM app_kv WHERE app = ? ORDER BY bucket", app).toArray();
  }

  /** The value of `key` as JSON text in `bucket`, or undefined. */
  get(app: string, bucket: number, key: string): string | undefined {
    this.#need();
    const row = this.#sql.exec("SELECT record, bucket, version, n, bytes, sealed FROM app_kv WHERE app = ? AND bucket = ?", app, bucket).toArray()[0];
    return row === undefined ? undefined : this.#open(row, app).get(key);
  }

  /** Every key of the app, unsorted. */
  keys(app: string): string[] {
    this.#need();
    return this.#rows(app).flatMap((row) => [...this.#open(row, app).keys()]);
  }

  /** How many items the app keeps and the bytes of their keys and values. */
  stats(app: string): KvStats {
    this.#need();
    let keys = 0;
    let bytes = 0;
    for (const row of this.#rows(app)) {
      for (const [key, value] of this.#open(row, app)) {
        keys += 1;
        bytes += itemBytes(key, value);
      }
    }
    return { keys, bytes };
  }

  /**
   * Puts `changes` onto the app's items as they are now, so a call that changed other keys meanwhile loses nothing: only the keys named change, and the last
   * commit wins for a key. All or none: when the result would hold more than `room` allows, nothing is written. Needs the keys.
   */
  apply(app: string, changes: ReadonlyMap<string, KvChange>, room: { readonly keys: number; readonly bytes: number }): KvApplied {
    this.#need();
    return this.#host.storage.transactionSync((): KvApplied => {
      const rows = new Map(this.#rows(app).map((row) => [integer(row.bucket), row]));
      const opened = new Map<number, Items>();
      for (const [bucket, row] of rows) {
        opened.set(bucket, this.#open(row, app));
      }
      const touched = merged(opened, changes);
      const total = totals(opened);
      if (total.keys > room.keys || total.bytes > room.bytes) {
        return { outcome: "full" };
      }
      let written = 0;
      for (const bucket of [...touched].sort((a, b) => a - b)) {
        written += this.#write(app, bucket, opened.get(bucket) ?? new Map(), rows.get(bucket));
      }
      if (touched.size > 0) {
        this.#host.sent();
      }
      return { outcome: "done", written };
    });
  }

  // One bucket written again, in the caller's transaction: sealed at its next version (a put still waiting unsent is replaced and keeps its version), or
  // deleted when it holds nothing. Answers the bytes of the envelope written.
  #write(app: string, bucket: number, items: Items, row: Record<string, SqlStorageValue> | undefined): number {
    if (items.size === 0) {
      if (row !== undefined) {
        this.#release(row);
      }
      return 0;
    }
    const record = row === undefined ? encodeBase64url(crypto.getRandomValues(new Uint8Array(16))) : text(row.record);
    const waiting =
      row === undefined
        ? []
        : this.#sql
            .exec("DELETE FROM outbox WHERE op = 'put' AND scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version", APP_KV_KIND, record)
            .toArray();
    const next = row === undefined ? 1 : integer(row.version) + 1;
    const version = waiting.length > 0 ? Math.min(...waiting.map((each) => integer(each.version))) : next;
    const ctx = context(record, version);
    const seal = this.#host.appSeal;
    const sealed =
      seal === undefined
        ? this.#host.keys.seal(ctx, paddedJson({ v: 1, app, bucket, entries: [...items] }))
        : this.#host.keys.seal(ctx, seal.seal(app, ctx, paddedJson({ v: 2, app, bucket, entries: [...items] })).sealed);
    const blob = sealed.slice().buffer;
    if (row === undefined) {
      this.#sql.exec(
        "INSERT INTO app_kv (record, app, bucket, version, n, bytes, sealed) VALUES (?, ?, ?, ?, ?, ?, ?)",
        record,
        app,
        bucket,
        version,
        items.size,
        sealed.length,
        blob,
      );
    } else {
      this.#sql.exec("UPDATE app_kv SET version = ?, n = ?, bytes = ?, sealed = ? WHERE record = ?", version, items.size, sealed.length, blob, record);
    }
    this.#host.copies?.put(ctx, sealed);
    return sealed.length;
  }

  // Lets go of a record whose row is going, in the caller's transaction. A first version still waiting unsent was never seen by the backend and simply goes. Any other
  // is followed by its delete: an earlier version may be there, and a changeset already made may still carry a put of it, which the delete after it answers.
  #release(row: Record<string, SqlStorageValue>): void {
    const record = text(row.record);
    const version = integer(row.version);
    this.#sql.exec("DELETE FROM app_kv WHERE record = ?", record);
    const unsent = this.#sql
      .exec("DELETE FROM outbox WHERE op = 'put' AND scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING id", APP_KV_KIND, record)
      .toArray().length;
    if (version === 1 && unsent > 0) {
      return;
    }
    this.#host.copies?.drop(context(record, version));
  }

  /**
   * Deletes every record of the app, here and at the backend (a put still unsent never goes; a sent one is followed by its delete), those written before the inner layer too, and, where
   * the app seal is made, destroys the app's folder key in the same transaction (`shred`), unless rows of the app stand in another store, so no row is left under a key that is gone. Needs
   * no key to delete. Answers how many records went.
   */
  wipe(app: string, shred?: Shred): number {
    return this.#host.storage.transactionSync(() => {
      const rows = this.#rows(app);
      for (const row of rows) {
        this.#release(row);
      }
      if (rows.length > 0) {
        this.#host.sent();
      }
      if (shred !== undefined && this.#host.appSeal !== undefined && !shred.held()) {
        this.#host.appSeal.shred(app, shred.mode);
      }
      return rows.length;
    });
  }

  /** The apps that keep anything, by id. */
  apps(): string[] {
    return this.#sql
      .exec("SELECT DISTINCT app FROM app_kv ORDER BY app")
      .toArray()
      .map((row) => text(row.app));
  }

  /** What each app keeps, for the Drive (client protocol, rule 780): the bytes of its envelopes and how many items, read from the rows and no counter. */
  usage(): { readonly app: string; readonly bytes: number; readonly count: number }[] {
    return this.#sql
      .exec("SELECT app, coalesce(sum(bytes), 0) AS bytes, coalesce(sum(n), 0) AS n FROM app_kv GROUP BY app")
      .toArray()
      .map((row) => ({ app: text(row.app), bytes: integer(row.bytes), count: integer(row.n) }));
  }
}
