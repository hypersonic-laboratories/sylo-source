// What the object keeps of the person's documents and waiting files, as totals kept when they are written and not counted when they are asked.
//
// The Library's 600-item cap is gone for an account whose documents are held in the Drive (`drive_docs` is `flipped`), so a count that walks every document
// is a walk the account's size makes longer, on every create, revision, room question and Drive write, and the object's storage bills each row it walks. These totals
// answer in one row. They sit in the object's key-value storage, so they are written in the same transaction as the rows they count, and a rolled-back
// write rolls them back too.
//
// What is counted, and where it may change (all in `sealed-store.ts` and `file-rows.ts`, and the move's flip in `docs-move.ts`):
//   count, bytes   the documents and their clear `bytes` column (what the Library's caps and `usage` read)
//   thumbs         the bytes of their thumbnails (the clear `bytes` column), so `bytes + thumbs` is what the person's documents, pictures and thumbnails are, whole and
//                  unpadded, wherever they are held: the Drive total shows these and never what the move into blobs makes of them (`DocsBackend`)
//   unverified     the bodies and thumbnails with no verified blob yet (`blob_ok = 0`): the move asks it at every write, and flips when it is none
//   uncopied       the documents whose words the backend holds no copy of yet (`copied` is empty)
//
// Each change wraps the rows it touches in `around`: the share of the one document (and its thumbnail) before and after, and the totals move by the difference, so a
// write path cannot add a half. A total that is missing, unreadable or would go below zero is counted again from the tables (`recount`, the one place the old scans
// live), so a cache lost or an upgrade of an older object makes it right once and never leaves it wrong.
import { paddedLength } from "./docs-pad.ts";

const TOTALS_KEY = "docs.totals";
const WAITING_KEY = "files.waiting";

/** What the documents hold, whole or one document's share. */
export interface DocShare {
  readonly count: number;
  readonly bytes: number;
  readonly thumbs: number;
  readonly unverified: number;
  readonly uncopied: number;
}

const KEYS = ["count", "bytes", "thumbs", "unverified", "uncopied"] as const;

type Row = Record<string, SqlStorageValue>;

/** `value` as the totals it is, or none when it is not a whole, non-negative number under each of `keys`. */
function whole<K extends string>(value: unknown, keys: readonly K[]): Record<K, number> | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const held = value as Record<string, unknown>;
  const kept = {} as Record<K, number>;
  for (const key of keys) {
    const one = held[key];
    if (typeof one !== "number" || !Number.isSafeInteger(one) || one < 0) {
      return undefined;
    }
    kept[key] = one;
  }
  return kept;
}

function number(value: SqlStorageValue | undefined): number {
  return typeof value === "number" ? value : 0;
}

export class DocTotals {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  /** The totals now: one row read, or a recount once where none is kept. */
  read(): DocShare {
    return whole(this.#storage.kv.get(TOTALS_KEY), KEYS) ?? this.recount();
  }

  /** Counts the tables again and keeps what they hold. The only scan of every document; the oracle the totals are held to. */
  recount(): DocShare {
    const { sql } = this.#storage;
    const documents = sql.exec("SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes FROM artifacts").one() as Row;
    const thumbs = sql.exec("SELECT coalesce(sum(bytes), 0) AS b FROM artifact_thumbs").one() as Row;
    const unverified =
      number((sql.exec("SELECT count(*) AS n FROM artifact_bodies WHERE blob_ok = 0").one() as Row).n) +
      number((sql.exec("SELECT count(*) AS n FROM artifact_thumbs WHERE blob_ok = 0").one() as Row).n);
    const uncopied = number((sql.exec("SELECT count(*) AS n FROM artifacts WHERE copied IS NULL").one() as Row).n);
    const counted = { count: number(documents.count), bytes: number(documents.bytes), thumbs: number(thumbs.b), unverified, uncopied };
    this.#storage.kv.put(TOTALS_KEY, counted);
    return counted;
  }

  /**
   * Keeps the count and bytes a scan of the documents just made (where the caps hold the table to a few hundred rows, so the scan is cheap and exact): the totals
   * follow what the table holds even where a row came by a path that does not wrap its change.
   */
  settle(count: number, bytes: number): void {
    const held = this.read();
    if (held.count !== count || held.bytes !== bytes) {
      this.#storage.kv.put(TOTALS_KEY, { ...held, count, bytes });
    }
  }

  /**
   * Runs `change`, which writes the rows of document `id` (its words, body and thumbnail), in the caller's transaction, and moves the totals by what that document's share
   * was and is.
   */
  around<T>(id: string, change: () => T): T {
    const before = this.#shareOf(id);
    const result = change();
    const after = this.#shareOf(id);
    this.#move({
      count: after.count - before.count,
      bytes: after.bytes - before.bytes,
      thumbs: after.thumbs - before.thumbs,
      unverified: after.unverified - before.unverified,
      uncopied: after.uncopied - before.uncopied,
    });
    return result;
  }

  /** A body's or thumbnail's blob was verified (`blob_ok` went from 0 to 1), in the transaction that wrote it: one fewer waits. What the person's total shows does not move. */
  verified(): void {
    this.#move({ count: 0, bytes: 0, thumbs: 0, unverified: -1, uncopied: 0 });
  }

  // One document's share: whether it exists, its bytes, and what only this object holds of it, by the same rule `recount` states for all.
  #shareOf(id: string): DocShare {
    const { sql } = this.#storage;
    const document = sql.exec("SELECT bytes, copied FROM artifacts WHERE id = ?", id).toArray()[0] as Row | undefined;
    const body = sql.exec("SELECT blob_ok FROM artifact_bodies WHERE id = ?", id).toArray()[0] as Row | undefined;
    const thumb = sql.exec("SELECT bytes, blob_ok FROM artifact_thumbs WHERE id = ?", id).toArray()[0] as Row | undefined;
    const bytes = number(document?.bytes);
    return {
      count: document === undefined ? 0 : 1,
      bytes,
      thumbs: number(thumb?.bytes),
      unverified: (body?.blob_ok === 0 ? 1 : 0) + (thumb?.blob_ok === 0 ? 1 : 0),
      uncopied: document !== undefined && document.copied === null ? 1 : 0,
    };
  }

  #move(delta: DocShare): void {
    if (KEYS.every((key) => delta[key] === 0)) {
      return;
    }
    const kept = whole(this.#storage.kv.get(TOTALS_KEY), KEYS);
    if (kept === undefined) {
      // None kept: counted from the tables as they are now, which has the change in it.
      this.recount();
      return;
    }
    const next = {
      count: kept.count + delta.count,
      bytes: kept.bytes + delta.bytes,
      thumbs: kept.thumbs + delta.thumbs,
      unverified: kept.unverified + delta.unverified,
      uncopied: kept.uncopied + delta.uncopied,
    };
    if (KEYS.some((key) => next[key] < 0)) {
      this.recount();
      return;
    }
    this.#storage.kv.put(TOTALS_KEY, next);
  }
}

/** The files that wait for a key, and their bytes: kept as `DocTotals` are. */
export class WaitingTotals {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  read(): { readonly count: number; readonly bytes: number } {
    return whole(this.#storage.kv.get(WAITING_KEY), ["count", "bytes"]) ?? this.recount();
  }

  recount(): { readonly count: number; readonly bytes: number } {
    const row = this.#storage.sql.exec("SELECT count(*) AS n, coalesce(sum(bytes), 0) AS b FROM files WHERE state = 'waiting'").one() as Row;
    const counted = { count: number(row.n), bytes: number(row.b) };
    this.#storage.kv.put(WAITING_KEY, counted);
    return counted;
  }

  /** Runs `change`, which writes the file `id`'s row, in the caller's transaction, and moves the totals by what that row's share was and is. */
  around<T>(id: string, change: () => T): T {
    const before = this.#shareOf(id);
    const result = change();
    const after = this.#shareOf(id);
    const delta = { count: after.count - before.count, bytes: after.bytes - before.bytes };
    if (delta.count !== 0 || delta.bytes !== 0) {
      const held = whole(this.#storage.kv.get(WAITING_KEY), ["count", "bytes"]);
      const next = held === undefined ? undefined : { count: held.count + delta.count, bytes: held.bytes + delta.bytes };
      if (next === undefined || next.count < 0 || next.bytes < 0) {
        this.recount();
      } else {
        this.#storage.kv.put(WAITING_KEY, next);
      }
    }
    return result;
  }

  #shareOf(id: string): { readonly count: number; readonly bytes: number } {
    const row = this.#storage.sql.exec("SELECT bytes FROM files WHERE id = ? AND state = 'waiting'", id).toArray()[0] as Row | undefined;
    return { count: row === undefined ? 0 : 1, bytes: number(row?.bytes) };
  }
}

// --- What the move into blobs adds at the backend, which the person's total does not show ---
//
// The padded blob form is by design (Drive spec 3.3), but the person must not pay for it: the Drive total, the bar, the Storage breakdown and the bytes past the plan show a
// document's, picture's and thumbnail's own, unpadded size (`DocTotals`: `bytes + thumbs`), so the move leaves each of them as it was, to the byte. What the backend counts
// for the same documents is more, and different, in three ways, all of which are this object's to take out of what the backend says:
//   - a blob is its padded plaintext sealed (a length, the plaintext and zeros up to the next 4 KiB times a power of two, then the envelope's own bytes);
//   - a blob deleted (a replaced version, a deleted document) leaves a tombstone at the backend for good, counted at most `TOMBSTONE_BYTES`;
//   - each document's words are a `core` record of kind `artifact` the backend holds as the catalog, counted at the size of its newest envelope.
// `DocsBackend` keeps the total of these, from the moment the backend took each (a blob's put answered ok, a changeset carrying a catalog record settled) to the moment it is
// gone, so the backend's real count minus this total plus the documents' own bytes is the shown count: a blob put and not yet verified is in the backend's count and in this
// one, so it is never counted twice. The backend's own count, which its wall tests, is never changed: the edge's `StorageSample.backend` is the real number and its `used`
// the shown one.
//
// Kept in the object's key-value storage as the totals are (no table, no index, so no storage version): one row for the total, one for each blob and each catalog record it
// holds the size of, which a package carries with the tables they describe. A total that is missing or unreadable is made again from the rows (`recount`), and a blob
// the rows name that this object kept no size of (a move made before the sizes were kept) is given the size the same padding and seal make of its bytes (`docBlobLength`).

const BACKEND_KEY = "docs.backend";
const BLOB_PREFIX = "docs.blob.";
const CATALOG_PREFIX = "docs.cat.";

/** What the backend counts of a deleted blob or record at most, and at most what it replaced (backend API, rule 79). */
export const TOMBSTONE_BYTES = 256;

/** What sealing a blob's plaintext under `core` adds to it (the envelope's header and tag): constant for the ids this object draws, and held to the real seal by a test. */
export const BLOB_SEAL_OVERHEAD = 260;

/** The backend's count of a blob that holds a payload of `length` bytes: the payload padded as `padForBlob` does, then sealed. */
export function docBlobLength(length: number): number {
  return BLOB_SEAL_OVERHEAD + paddedLength(4 + length);
}

/** A change the backend took, as the outbox kept it: what it did to which record, and the length of the envelope it carried. */
export interface CatalogChange {
  readonly op: "put" | "delete";
  readonly record: string;
  readonly size: number;
}

export class DocsBackend {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  /** The bytes the backend counts of what the move put there: one row read, or made again once where none is kept. */
  read(): number {
    const held = this.#held() ?? this.recount();
    return held.live + held.gone;
  }

  /**
   * Counts what is kept again: the sizes of every blob and catalog record held (a blob the tables name with no size kept is given the size its bytes make), and the
   * tombstones kept before, which no table says (lost with the total, they count as none: they show, as before the move was counted, until the account is rebuilt).
   */
  recount(): { readonly live: number; readonly gone: number } {
    const { sql, kv } = this.#storage;
    // A body's payload is its head (`{"v":1,"id":"<id>"}` and a newline, as `#sealBody` writes it) and its text; a thumbnail's is its picture.
    const named = [
      "SELECT t.blob AS blob, a.bytes + 16 + length(a.id) AS payload FROM artifact_bodies t JOIN artifacts a ON a.id = t.id WHERE t.blob IS NOT NULL AND t.blob_ok = 1",
      "SELECT t.blob AS blob, t.bytes AS payload FROM artifact_thumbs t WHERE t.blob IS NOT NULL AND t.blob_ok = 1",
    ];
    for (const query of named) {
      for (const row of sql.exec(query).toArray()) {
        const key = BLOB_PREFIX + String(row.blob);
        if (typeof kv.get(key) !== "number") {
          kv.put(key, docBlobLength(number(row.payload)));
        }
      }
    }
    let live = 0;
    for (const prefix of [BLOB_PREFIX, CATALOG_PREFIX]) {
      for (const [, value] of kv.list({ prefix })) {
        live += typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
      }
    }
    const kept = whole(kv.get(BACKEND_KEY), ["gone"] as const);
    const counted = { live, gone: kept?.gone ?? 0 };
    kv.put(BACKEND_KEY, counted);
    return counted;
  }

  /** The backend took blob `blob`, `size` bytes of it, in the same turn its put was answered ok. */
  blobHeld(blob: string, size: number): void {
    this.#hold(BLOB_PREFIX + blob, size);
  }

  /** The backend deleted blob `blob` (or never held it): what it counted of it is now at most a tombstone. */
  blobGone(blob: string): void {
    this.#drop(BLOB_PREFIX + blob);
  }

  /** The changes of a changeset the backend took, in the order they were applied, in the transaction that takes them out of the outbox. */
  catalogSettled(changes: readonly CatalogChange[]): void {
    for (const change of changes) {
      if (change.op === "put") {
        this.#hold(CATALOG_PREFIX + change.record, change.size);
      } else {
        this.#drop(CATALOG_PREFIX + change.record);
      }
    }
  }

  #held(): { readonly live: number; readonly gone: number } | undefined {
    return whole(this.#storage.kv.get(BACKEND_KEY), ["live", "gone"] as const);
  }

  #hold(key: string, size: number): void {
    const held = this.#held() ?? this.recount();
    const before = this.#storage.kv.get(key);
    const was = typeof before === "number" ? before : 0;
    this.#storage.kv.put(key, size);
    this.#keep({ live: held.live - was + size, gone: held.gone });
  }

  #drop(key: string): void {
    const held = this.#held() ?? this.recount();
    const before = this.#storage.kv.get(key);
    if (typeof before !== "number") {
      return;
    }
    this.#storage.kv.delete(key);
    this.#keep({ live: held.live - before, gone: held.gone + Math.min(TOMBSTONE_BYTES, before) });
  }

  #keep(next: { readonly live: number; readonly gone: number }): void {
    if (next.live < 0 || next.gone < 0) {
      this.recount();
      return;
    }
    this.#storage.kv.put(BACKEND_KEY, next);
  }
}

/**
 * The catalog records a settled changeset carried, handed to the ledger in the transaction that takes the changeset off the outbox (`Outbox.settle`): `kind` is the
 * catalog's record kind. Nothing is read or written where the changeset carried none, which is every changeset of a person whose documents have not moved.
 */
export function settleCatalog(storage: DurableObjectStorage, batch: string, kind: string): void {
  const rows = storage.sql
    .exec("SELECT op, record, length(envelope) AS size FROM outbox WHERE batch = ? AND scope = 'core' AND kind = ? ORDER BY id", batch, kind)
    .toArray();
  if (rows.length > 0) {
    new DocsBackend(storage).catalogSettled(
      rows.map((row) => ({ op: row.op === "delete" ? ("delete" as const) : ("put" as const), record: String(row.record), size: number(row.size) })),
    );
  }
}
