// The blobs of a Sylo that lives on the person's own computer (backend API spec, rules 47 to 52): each envelope a file in the home's blob
// folder, which workerd serves to this Worker alone as a writable disk service and which is the home's volume (`diskVolume`, the one interface
// Drive's places share), and in this object's SQLite what the backend's row holds: the blob's scope, size, the digest of its first upload,
// and once deleted, its tombstone and the delete's key. Every byte on disk is an envelope.
//
// The blobs it keeps go with the home's packages as files (crypto objects spec, rule 286; the home spec, rule 45): each file is a kept blob's
// envelope as stored, named by the digest its row holds, which is that envelope's SHA-256. `keptBlobs` lists them for an export, `keptBlobsOf`
// reads them from a package's rows for an import, and `LocalFiles` writes an import's files to the folder before its rows are taken.

import { ID_TEXT } from "@sylo/protocol/api/routes";
import { readAll, type Volume } from "@sylo/protocol/volume";
import type { FileSink, PlannedTable } from "../package.ts";
import type { BackendAnswer } from "../sylo-backend.ts";
import { type BlobPlaces, MAX_BLOB_BYTES, nameOf, sameBytes, written } from "./blob-places.ts";
import { diskVolume, inTurn, type Turns } from "./disk-volume.ts";
import { DELETION_BYTES, type EnvelopeContext, type StoredBytes } from "./records.ts";

export { MAX_BLOB_BYTES };

export const BLOB_TABLES = ["home_blobs", "home_blob_deletes"] as const;

/** A blob the store keeps (no tombstone): its id, and its file's SHA-256 and length. */
export interface KeptBlob {
  readonly id: string;
  readonly hash: Uint8Array;
  readonly size: number;
}

/** The blobs a storage keeps, in id order: none where the store was never made (a cloud Sylo's object). */
export function keptBlobs(storage: DurableObjectStorage): readonly KeptBlob[] {
  const made = storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'home_blobs'").toArray().length > 0;
  if (!made) {
    return [];
  }
  return storage.sql
    .exec("SELECT id, size, digest FROM home_blobs WHERE deleted_idem IS NULL ORDER BY id")
    .toArray()
    .map((row) => ({ id: String(row.id), size: Number(row.size), hash: row.digest instanceof ArrayBuffer ? new Uint8Array(row.digest) : new Uint8Array() }));
}

/**
 * The blobs a package's rows keep, as `keptBlobs` reads a storage: none without the table; undefined for rows out of the store's form (an id
 * that isn't id text, a size or digest of another type), which the import refuses.
 */
export function keptBlobsOf(tables: readonly PlannedTable[]): readonly KeptBlob[] | undefined {
  const table = tables.find((each) => each.name === "home_blobs");
  if (table === undefined) {
    return [];
  }
  const at = (column: string): number => table.columns.indexOf(column) + (table.rowid ? 1 : 0);
  const [id, size, digest, deleted] = [at("id"), at("size"), at("digest"), at("deleted_idem")];
  if ([id, size, digest, deleted].some((index) => index < (table.rowid ? 1 : 0))) {
    return undefined;
  }
  const kept: KeptBlob[] = [];
  for (const row of table.rows) {
    const [idValue, sizeValue, digestValue, deletedValue] = [row[id], row[size], row[digest], row[deleted]];
    if (deletedValue?.type !== "null") {
      continue;
    }
    if (idValue?.type !== "text" || !ID_TEXT.test(idValue.value) || sizeValue?.type !== "integer" || digestValue?.type !== "blob") {
      return undefined;
    }
    kept.push({ id: idValue.value, size: sizeValue.value, hash: digestValue.value });
  }
  return kept;
}

/** An import's files into the store's folder, each under its blob's id, as `LocalBlobs.put` writes one (rule 45). */
export class LocalFiles implements FileSink {
  readonly #volume: Volume;
  readonly #uploads: Turns;

  /** `LocalBlobs.files` makes these: the volume and the uploads' turns are those of the store that owns the folder. */
  constructor(volume: Volume, uploads: Turns) {
    this.#volume = volume;
    this.#uploads = uploads;
  }

  async put(id: string, bytes: Uint8Array): Promise<void> {
    if (!ID_TEXT.test(id)) {
      throw new Error("not a blob's id");
    }
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
    // The id's turn is the store's too: the file this writes, and what `written` may replace, are never between a store's upload of the same id.
    const wrote = await inTurn(this.#uploads, id.toLowerCase(), () => written(this.#volume, nameOf(id), bytes, digest));
    if (!wrote) {
      throw new Error("the file wasn't written");
    }
  }

  async remove(ids: readonly string[]): Promise<void> {
    for (const id of ids.filter((each) => ID_TEXT.test(each))) {
      await inTurn(this.#uploads, id.toLowerCase(), () => this.#volume.delete(nameOf(id)));
    }
  }
}

/**
 * The home's own place: the blob folder as a volume, whose id is `home`, with no limit but the disk's. None where no folder is bound. The turns that
 * keep a put create-only belong to the volume, so every writer of the folder must take them from the same one: `LocalBlobs` is given it, and hands it
 * to an import's files.
 */
export function homeVolume(env: { readonly HOME_BLOBS?: Fetcher; readonly HOME_BLOBS_UNLISTED?: string }): Volume | undefined {
  if (env.HOME_BLOBS === undefined) {
    return undefined;
  }
  return diskVolume({ id: "home", disk: env.HOME_BLOBS, ...(env.HOME_BLOBS_UNLISTED === undefined ? {} : { unlisted: true }) });
}

type Refusal = { readonly ok: false; readonly status: number; readonly code: string; readonly detail?: string };

function refused(status: number, code: string, detail?: string): Refusal {
  return { ok: false, status, code, ...(detail === undefined ? {} : { detail }) };
}

export class LocalBlobs {
  readonly #storage: DurableObjectStorage;
  readonly #places: BlobPlaces;
  readonly #context: (envelope: Uint8Array) => EnvelopeContext;
  readonly #now: () => number;
  // The uploads under way, one at a time per id (and per id's case, which a computer's disk does not tell apart), shared with an import's files and a drain.
  readonly #uploads: Turns;

  constructor(storage: DurableObjectStorage, places: BlobPlaces, context: (envelope: Uint8Array) => EnvelopeContext, now: () => number = Date.now) {
    this.#storage = storage;
    this.#places = places;
    this.#uploads = places.turns;
    this.#context = context;
    this.#now = now;
    storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS home_blobs (id TEXT PRIMARY KEY, scope TEXT NOT NULL, size INTEGER NOT NULL, digest BLOB NOT NULL, at INTEGER NOT NULL, deleted_idem TEXT)",
    );
    storage.sql.exec("CREATE TABLE IF NOT EXISTS home_blob_deletes (idem TEXT PRIMARY KEY, id TEXT NOT NULL)");
  }

  /** Where the blobs are kept: the disk and the buckets (rule 76). */
  get places(): BlobPlaces {
    return this.#places;
  }

  /** The files of an import, written through this store's volume and its uploads' turns: undefined without a folder. */
  files(): LocalFiles | undefined {
    return this.#places.disk === undefined ? undefined : new LocalFiles(this.#places.disk, this.#uploads);
  }

  /**
   * Stores a blob once (rule 49): the same bytes again, even after a delete, are answered as the first time and change nothing; other bytes
   * under the id are `blob_exists`. The file is written before its row, so a row always names a file that is there.
   */
  async put(
    id: string,
    envelope: Uint8Array,
  ): Promise<BackendAnswer<{ readonly id: string; readonly scope: string; readonly size: number; readonly at: number }>> {
    if (!ID_TEXT.test(id) || envelope.length === 0 || envelope.length > MAX_BLOB_BYTES) {
      return refused(400, "invalid_request");
    }
    // The bytes' own hash, to know the first upload again (rule 49, step 1), not Sylo protocol crypto.
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", envelope));
    // The file, the row and the answer of an id are one step: another upload of it waits, then finds the first one's row.
    return inTurn(this.#uploads, id.toLowerCase(), () => this.#store(id, envelope, digest));
  }

  async #store(
    id: string,
    envelope: Uint8Array,
    digest: Uint8Array,
  ): Promise<BackendAnswer<{ readonly id: string; readonly scope: string; readonly size: number; readonly at: number }>> {
    const stored = this.#row(id);
    if (stored !== undefined) {
      return sameBytes(stored.digest, digest) ? { ok: true, body: { id, scope: stored.scope, size: stored.size, at: stored.at } } : refused(409, "blob_exists");
    }
    const decoded = this.#context(envelope);
    if (!decoded.ok) {
      return refused(400, "invalid_envelope", decoded.code);
    }
    const { ctx } = decoded;
    const scope = ctx.scope;
    if (ctx.use !== "blob" || ctx.id !== id || typeof scope !== "string" || Object.keys(ctx).length !== 3) {
      return refused(400, "wrong_context");
    }
    if (!decoded.auth) {
      return refused(400, "not_authenticated");
    }
    // The blob goes to the first bucket that takes it, else the disk, which while the agent says it is under rule 36's line waits for room (the home spec, rules 36, 47 and 76).
    // An id that differs from a stored one only in case is one file on a computer's case-insensitive disk: it would replace that blob's file.
    if (this.#storage.sql.exec("SELECT 1 FROM home_blobs WHERE lower(id) = lower(?) AND id != ?", id, id).toArray().length > 0) {
      return refused(409, "blob_exists");
    }
    const placed = await this.#places.put(id, envelope, digest);
    if (!placed.ok) {
      return placed.code === "disk_full" ? refused(507, "disk_full") : refused(503, "unavailable");
    }
    const at = this.#now();
    try {
      this.#storage.transactionSync(() => {
        this.#storage.sql.exec(
          "INSERT INTO home_blobs (id, scope, size, digest, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING",
          id,
          scope,
          envelope.length,
          digest,
          at,
        );
        if (placed.place !== undefined) {
          this.#places.keep(id, placed.place);
        }
      });
    } finally {
      // Only now is the bucket's object one its rows name, so the bucket may be told it is emptied.
      placed.release();
    }
    const row = this.#row(id);
    return row !== undefined && sameBytes(row.digest, digest)
      ? { ok: true, body: { id, scope: row.scope, size: row.size, at: row.at } }
      : refused(409, "blob_exists");
  }

  /** A blob's envelope (rule 50): `blob_not_found` for one never stored or deleted. */
  async get(id: string): Promise<BackendAnswer<Uint8Array>> {
    const row = ID_TEXT.test(id) ? this.#row(id) : undefined;
    if (row === undefined || row.deleted !== undefined) {
      return refused(404, "blob_not_found");
    }
    const read = await (await this.#places.forGet(id))?.get(nameOf(id));
    if (read === undefined) {
      return refused(503, "unavailable");
    }
    if (!read.ok) {
      // The row says it is stored and the file is gone: a disk lost under this storage, which no retry mends.
      return read.failure.code === "not_found" ? refused(404, "blob_not_found") : refused(503, "unavailable");
    }
    const bytes = await readAll(read.value);
    return bytes === undefined ? refused(503, "unavailable") : { ok: true, body: bytes };
  }

  /**
   * Deletes a blob once per `idem` (rule 52), keeping its tombstone for good, so its id is never written again with other bytes. A blob not
   * stored is answered as deleted with nothing kept, and the same `idem` for another blob is `id_reused`.
   */
  async delete(id: string, idem: string): Promise<BackendAnswer<Record<string, never>>> {
    if (!ID_TEXT.test(id) || !ID_TEXT.test(idem)) {
      return refused(400, "invalid_request");
    }
    const earlier = this.#storage.sql.exec("SELECT id FROM home_blob_deletes WHERE idem = ?", idem).toArray()[0];
    if (earlier !== undefined) {
      return earlier.id === id ? { ok: true, body: {} } : refused(409, "id_reused");
    }
    const row = this.#row(id);
    if (row === undefined || row.deleted !== undefined) {
      return { ok: true, body: {} };
    }
    // The tombstone first: once it is written the blob is gone to every reader, and a file left by a failed removal holds only an envelope.
    this.#storage.transactionSync(() => {
      this.#storage.sql.exec("UPDATE home_blobs SET deleted_idem = ? WHERE id = ?", idem, id);
      this.#storage.sql.exec("INSERT INTO home_blob_deletes (idem, id) VALUES (?, ?)", idem, id);
      this.#places.markGone(id);
    });
    await this.#places.remove(id);
    return { ok: true, body: {} };
  }

  /** Whether the store holds a blob of `id`, live or deleted: one a copy from the backend leaves as it is (the home spec, rule 50). */
  holds(id: string): boolean {
    return ID_TEXT.test(id) && this.#row(id) !== undefined;
  }

  /**
   * The bytes the blobs hold as the backend counts a user's (backend API spec, rules 79 and 145): each envelope as stored, a tombstone the smaller of 256 and
   * what it replaced, with the share that is `files`. The backend counts no blob as memory.
   */
  counted(): StoredBytes {
    const size = `CASE WHEN deleted_idem IS NULL THEN size ELSE MIN(size, ${DELETION_BYTES}) END`;
    const row = this.#storage.sql
      .exec(`SELECT COALESCE(SUM(${size}), 0) AS used, COALESCE(SUM(CASE WHEN scope = 'files' THEN ${size} ELSE 0 END), 0) AS files FROM home_blobs`)
      .one();
    return { used: Number(row.used), memory: 0, files: Number(row.files) };
  }

  #row(id: string): { readonly scope: string; readonly size: number; readonly digest: Uint8Array; readonly at: number; readonly deleted?: string } | undefined {
    const row = this.#storage.sql.exec("SELECT scope, size, digest, at, deleted_idem FROM home_blobs WHERE id = ?", id).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const digest = row.digest instanceof ArrayBuffer ? new Uint8Array(row.digest) : new Uint8Array();
    return {
      scope: String(row.scope),
      size: Number(row.size),
      digest,
      at: Number(row.at),
      ...(row.deleted_idem === null ? {} : { deleted: String(row.deleted_idem) }),
    };
  }
}
