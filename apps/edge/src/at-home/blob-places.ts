// Where a home's blobs are kept (the home spec, rule 76): this computer's disk, and the buckets the person gave their computer, each a volume
// (`packages/protocol/src/volume.ts`). This is the ONE place that decides where a new blob goes and where an old one is read from:
// - a new blob goes to the first bucket, in the order the person added them, that is ready, not leaving and has room for it; then to the disk, with
//   rule 36's line. A bucket that is full, away or throttled is passed over; only the disk's refusal reaches the person;
// - an old blob is read from the place its row in `home_blob_places` names, and from the disk when it has none (a blob on the disk has no row, so
//   a home with no bucket holds none);
// - a bucket the person is removing (`leaving`) takes nothing new, and `drain` moves what it holds, a blob at a time, to the other places. A blob's
//   old object goes only after its copy was read back and checked, and the computer is told to forget the bucket only when no blob and no object
//   deleted too late are left there.
//
// The runtime knows a bucket by its id, name, size and whether it is leaving; where it is and how it is reached stays with the keeper.
import { ID_TEXT } from "@sylo/protocol/api/routes";
import type { DrivePlace } from "@sylo/protocol/client/drive";
import { readAll, streamOf, type Volume } from "@sylo/protocol/volume";
import { diskLow } from "./disk.ts";
import { inTurn, type Turns } from "./disk-volume.ts";
import { type KeeperService, keeperVolume } from "./keeper-volume.ts";

/** The largest blob, as the backend takes it (rule 47). */
export const MAX_BLOB_BYTES = 67_108_864;
/** The id of the disk place, which has no row of its own: a blob without one is on it. */
export const DISK_PLACE = "home";
/** How long a list of places is believed, and how long a place that did not answer is left alone for writes. */
export const PLACES_MS = 30_000;
const KEEPER = "http://keeper";
const LIST_TIMEOUT_MS = 5_000;
/** The rows a drain looks at in one page. */
const DRAIN_PAGE = 20;

/** A blob's name in the volume: under a folder of its id's first two characters, so no one folder holds them all. Ids are id text, so no name leaves it. */
export function nameOf(id: string): string {
  return `${id.slice(0, 2)}/${id}`;
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/**
 * Puts bytes under a name no row of the store holds. A volume writes a name once, so a file already there (what a crash left between the file and
 * its row, or an earlier import) is kept when it holds these same bytes and replaced when it holds others: nothing else can be writing the name.
 */
export async function written(volume: Volume, name: string, bytes: Uint8Array, digest: Uint8Array): Promise<boolean> {
  const put = await volume.put(name, streamOf(bytes), bytes.length, digest);
  if (put.ok || put.failure.code !== "exists") {
    return put.ok;
  }
  const there = await volume.get(name);
  const held = there.ok ? await readAll(there.value, MAX_BLOB_BYTES) : undefined;
  if (held !== undefined && sameBytes(held, bytes)) {
    return true;
  }
  await volume.delete(name);
  return (await volume.put(name, streamOf(bytes), bytes.length, digest)).ok;
}

/** A bucket as the keeper lists it: nothing of where it is. */
export interface ListedPlace {
  readonly id: string;
  readonly name: string;
  readonly capacity: number;
  readonly leaving: boolean;
}

function listedOf(json: unknown): { readonly free: number; readonly places: readonly ListedPlace[] } | undefined {
  if (typeof json !== "object" || json === null) {
    return undefined;
  }
  const { free, places } = json as { readonly free?: unknown; readonly places?: unknown };
  if (typeof free !== "number" || !Number.isFinite(free) || free < 0 || !Array.isArray(places)) {
    return undefined;
  }
  const out: ListedPlace[] = [];
  for (const each of places as unknown[]) {
    const place = (each ?? {}) as {
      readonly id?: unknown;
      readonly name?: unknown;
      readonly role?: unknown;
      readonly capacity?: unknown;
      readonly leaving?: unknown;
    };
    if (
      typeof place.id !== "string" ||
      !ID_TEXT.test(place.id) ||
      place.id === DISK_PLACE ||
      typeof place.name !== "string" ||
      place.role !== "store" ||
      typeof place.capacity !== "number" ||
      !Number.isSafeInteger(place.capacity) ||
      place.capacity < 0 ||
      typeof place.leaving !== "boolean"
    ) {
      return undefined;
    }
    out.push({ id: place.id, name: place.name, capacity: place.capacity, leaving: place.leaving });
  }
  return { free, places: out };
}

/** Where a new blob went: the bucket's id, or none for the disk. */
export type Placed =
  | { readonly ok: true; readonly place: string | undefined; readonly release: () => void }
  | { readonly ok: false; readonly code: "disk_full" | "unavailable" };

interface Entry {
  info: ListedPlace;
  volume: Volume;
  /** When a write to it was last tried, to leave one that did not answer alone for `PLACES_MS`. */
  triedAt: number;
}

interface Row {
  readonly id: string;
  readonly place: string;
  readonly gone: boolean;
}

/** A bucket that is not being emptied is ready or away, as its volume says. */
const stateOf = (state: string): "ready" | "away" => (state === "ready" ? "ready" : "away");

export class BlobPlaces {
  readonly #storage: DurableObjectStorage;
  readonly #keeper: KeeperService | undefined;
  readonly #disk: Volume | undefined;
  readonly #now: () => number;
  readonly #entries = new Map<string, Entry>();
  #free = 0;
  #listedAt = Number.NEGATIVE_INFINITY;
  #listing: Promise<void> | undefined;
  #ticking: Promise<void> | undefined;
  /** The writes to each bucket from the moment one starts until its row is kept: a bucket is not told it is emptied while any is under way (guard N6). */
  readonly #inflight = new Map<string, number>();
  /** The uploads under way, one at a time per id (and per id's case, which a computer's disk does not tell apart), shared with an import's files. */
  readonly turns: Turns = new Map();

  constructor(storage: DurableObjectStorage, keeper: KeeperService | undefined, disk: Volume | undefined, now: () => number = Date.now) {
    this.#storage = storage;
    this.#keeper = keeper;
    this.#disk = disk;
    this.#now = now;
    storage.sql.exec("CREATE TABLE IF NOT EXISTS home_blob_places (id TEXT PRIMARY KEY, place TEXT NOT NULL, gone INTEGER NOT NULL DEFAULT 0)");
  }

  /** The disk's volume: none where no folder is bound. */
  get disk(): Volume | undefined {
    return this.#disk;
  }

  /** Whether a bucket holds, or still holds, any blob: a home's blobs are on its disk alone while this is false. */
  holdsAny(): boolean {
    return this.#storage.sql.exec("SELECT 1 FROM home_blob_places LIMIT 1").toArray().length > 0;
  }

  /** The buckets as the keeper lists them, at most once in `PLACES_MS` unless `force` says a notice came. A keeper that does not answer leaves the list as it was. */
  refresh(force = false): Promise<void> {
    if (this.#keeper === undefined || (!force && this.#now() - this.#listedAt < PLACES_MS)) {
      return Promise.resolve();
    }
    this.#listing ??= this.#list(this.#keeper).finally(() => {
      this.#listing = undefined;
    });
    return this.#listing;
  }

  async #list(keeper: KeeperService): Promise<void> {
    let listed: ReturnType<typeof listedOf>;
    try {
      const response = await keeper.fetch(`${KEEPER}/places`, { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
      listed = response.status === 200 ? listedOf(await response.json()) : undefined;
    } catch {
      listed = undefined;
    }
    if (listed === undefined) {
      return;
    }
    this.#listedAt = this.#now();
    this.#free = listed.free;
    const keep = new Set(listed.places.map((place) => place.id));
    for (const id of [...this.#entries.keys()]) {
      if (!keep.has(id)) {
        this.#entries.delete(id);
      }
    }
    for (const info of listed.places) {
      const had = this.#entries.get(info.id);
      if (had !== undefined && had.info.capacity === info.capacity) {
        had.info = info;
        continue;
      }
      const room = { capacity: info.capacity, used: () => this.usedBy(info.id) };
      this.#entries.set(info.id, { info, volume: keeperVolume({ id: info.id, keeper, room }), triedAt: Number.NEGATIVE_INFINITY });
    }
  }

  /** The bytes a bucket holds of blobs not deleted. */
  usedBy(place: string): number {
    const row = this.#storage.sql
      .exec(
        "SELECT COALESCE(SUM(b.size), 0) AS used FROM home_blob_places p JOIN home_blobs b ON b.id = p.id WHERE p.place = ? AND p.gone = 0 AND b.deleted_idem IS NULL",
        place,
      )
      .one();
    return Number(row.used);
  }

  /**
   * Writes a new blob where it goes: the first bucket that takes it, else the disk (which refuses for rule 36's line). The caller keeps the row of the
   * place named in the answer, in the same step as the blob's own, and then calls `release` (also when it does not keep it): until then the bucket is not
   * told it is emptied.
   */
  async put(id: string, envelope: Uint8Array, digest: Uint8Array): Promise<Placed> {
    await this.refresh();
    for (const entry of await this.#open(envelope.length)) {
      entry.triedAt = this.#now();
      const release = this.#hold(entry.info.id);
      if (await written(entry.volume, nameOf(id), envelope, digest)) {
        return { ok: true, place: entry.info.id, release };
      }
      release();
    }
    if (diskLow(this.#storage.kv)) {
      return { ok: false, code: "disk_full" };
    }
    if (this.#disk === undefined) {
      return { ok: false, code: "unavailable" };
    }
    return (await written(this.#disk, nameOf(id), envelope, digest))
      ? { ok: true, place: undefined, release: () => undefined }
      : { ok: false, code: "unavailable" };
  }

  /** Counts a write to a bucket as under way; the returned function ends it, once. */
  #hold(place: string): () => void {
    this.#inflight.set(place, (this.#inflight.get(place) ?? 0) + 1);
    let ended = false;
    return () => {
      if (!ended) {
        ended = true;
        this.#inflight.set(place, (this.#inflight.get(place) ?? 1) - 1);
      }
    };
  }

  /** The buckets a blob of `size` may go to now, in the order they were added: ready or not tried lately, not leaving, with room. */
  async #open(size: number, except?: string): Promise<Entry[]> {
    const open: Entry[] = [];
    for (const entry of this.#entries.values()) {
      if (entry.info.leaving || entry.info.id === except) {
        continue;
      }
      const space = await entry.volume.space();
      const lately = this.#now() - entry.triedAt < PLACES_MS;
      if (space.state === "ready" || !lately) {
        if (space.used === undefined || space.capacity === undefined || space.used + size <= space.capacity) {
          open.push(entry);
        }
      }
    }
    return open;
  }

  /** The place a stored blob is in: the volume its row names, else the disk. Undefined for a bucket the keeper no longer lists. */
  volumeOf(id: string): Volume | undefined {
    const row = this.#row(id);
    if (row === undefined) {
      return this.#disk;
    }
    return this.#entries.get(row.place)?.volume;
  }

  /** Reads a stored blob's volume, asking the keeper for its buckets once when the blob's is not known yet. */
  async forGet(id: string): Promise<Volume | undefined> {
    if (this.#row(id) !== undefined && this.#entries.size === 0) {
      await this.refresh(true);
    }
    return this.volumeOf(id);
  }

  /** The row that names a stored blob's bucket; none for a blob on the disk. */
  placeOf(id: string): string | undefined {
    return this.#row(id)?.place;
  }

  /** The step that makes a blob one a bucket holds: called inside the storage transaction that writes its row. */
  keep(id: string, place: string): void {
    this.#storage.sql.exec("INSERT INTO home_blob_places (id, place, gone) VALUES (?, ?, 0) ON CONFLICT (id) DO NOTHING", id, place);
  }

  /** Marks a deleted blob's object as one still to remove: called inside the transaction that writes its tombstone. */
  markGone(id: string): void {
    this.#storage.sql.exec("UPDATE home_blob_places SET gone = 1 WHERE id = ?", id);
  }

  /** Removes a deleted blob's object from where it is, and its row once that is done; a failure leaves the row for the next notice. */
  async remove(id: string): Promise<void> {
    const row = this.#row(id);
    if (row === undefined) {
      await this.#disk?.delete(nameOf(id));
      return;
    }
    await this.#removeObject(row);
  }

  async #removeObject(row: Row): Promise<void> {
    const entry = this.#entries.get(row.place);
    const blob = row.id.includes("/") ? row.id.slice(row.id.indexOf("/") + 1) : row.id;
    if (entry === undefined || !ID_TEXT.test(blob)) {
      return;
    }
    const deleted = await entry.volume.delete(nameOf(blob));
    // An object that is not there is as removed as one that was.
    if (deleted.ok || deleted.failure.code === "not_found") {
      this.#storage.sql.exec("DELETE FROM home_blob_places WHERE id = ? AND gone = 1", row.id);
    }
  }

  /** Retries the removal of every object that a delete could not reach. */
  async retryGone(): Promise<void> {
    const rows = this.#storage.sql.exec("SELECT id, place, gone FROM home_blob_places WHERE gone = 1").toArray();
    for (const each of rows) {
      await this.#removeObject({ id: String(each.id), place: String(each.place), gone: true });
    }
  }

  /** The agent's notice that the runtime is running (rule 47): the list read again, deletes retried and a leaving bucket drained, one pass at a time. */
  tick(): Promise<void> {
    if (this.#keeper === undefined) {
      return Promise.resolve();
    }
    this.#ticking ??= (async () => {
      await this.refresh(true);
      await this.retryGone();
      await this.drain();
    })()
      .catch(() => undefined)
      .finally(() => {
        this.#ticking = undefined;
      });
    return this.#ticking;
  }

  /**
   * Moves what a leaving bucket holds to the other places, a blob at a time. It stops, keeping everything where it is, when no place has room or the bucket
   * does not answer; the next notice goes on. When nothing live and nothing to remove is left there, the computer is told, and forgets the bucket.
   */
  async drain(): Promise<void> {
    for (const entry of [...this.#entries.values()].filter((each) => each.info.leaving)) {
      if (!(await this.#drainOne(entry))) {
        continue;
      }
      const left = this.#storage.sql.exec("SELECT 1 FROM home_blob_places WHERE place = ? LIMIT 1", entry.info.id).toArray();
      // Nothing is told after the last look at the rows and the writes under way, in one step: a write that begins later is refused by the keeper.
      if (left.length === 0 && (this.#inflight.get(entry.info.id) ?? 0) === 0) {
        await this.#emptied(entry.info.id);
      }
    }
  }

  /** Moves a leaving bucket's live blobs; false when something stopped it before the last one. */
  async #drainOne(entry: Entry): Promise<boolean> {
    let after = "";
    for (;;) {
      const rows = this.#storage.sql
        .exec(
          "SELECT p.id AS id FROM home_blob_places p JOIN home_blobs b ON b.id = p.id WHERE p.place = ? AND p.gone = 0 AND b.deleted_idem IS NULL AND p.id > ? ORDER BY p.id LIMIT ?",
          entry.info.id,
          after,
          DRAIN_PAGE,
        )
        .toArray();
      if (rows.length === 0) {
        return true;
      }
      for (const each of rows) {
        const id = String(each.id);
        after = id;
        const moved = await inTurn(this.turns, id.toLowerCase(), () => this.#move(entry, id));
        if (moved === "stop") {
          return false;
        }
      }
    }
  }

  async #move(from: Entry, id: string): Promise<"moved" | "skipped" | "stop"> {
    const row = this.#storage.sql
      .exec(
        "SELECT b.size AS size, b.digest AS digest, b.deleted_idem AS deleted, p.place AS place, p.gone AS gone FROM home_blobs b JOIN home_blob_places p ON p.id = b.id WHERE b.id = ?",
        id,
      )
      .toArray()[0];
    if (row === undefined || row.deleted !== null || Number(row.gone) !== 0 || row.place !== from.info.id) {
      return "skipped";
    }
    const digest = row.digest instanceof ArrayBuffer ? new Uint8Array(row.digest) : undefined;
    const size = Number(row.size);
    const read = await from.volume.get(nameOf(id));
    if (digest === undefined || !read.ok) {
      return "stop";
    }
    const bytes = await readAll(read.value, MAX_BLOB_BYTES);
    // What the bucket gave back must be the blob the row names before anything is copied, so a wrong body is never made a second copy.
    if (bytes === undefined || bytes.length !== size || !sameBytes(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))), digest)) {
      return "stop";
    }
    const target = await this.#target(id, bytes, digest, from.info.id);
    if (target === undefined) {
      return "stop";
    }
    // The copy is read back before the old object goes: its size is the row's, and the volume checked the bytes against the digest as they were put.
    const copy = await target.volume.head(nameOf(id));
    if (!copy.ok || copy.value?.size !== size) {
      return "stop";
    }
    // The row flips only if the blob is still live and still in the bucket (a delete may have come while it was copied), and the old object gets a row of
    // its own in the same step: the bucket is not forgotten while it holds one.
    const stillThere = this.#storage.transactionSync(() => {
      const flipped =
        target.place === undefined
          ? this.#storage.sql.exec("DELETE FROM home_blob_places WHERE id = ? AND place = ? AND gone = 0", id, from.info.id)
          : this.#storage.sql.exec("UPDATE home_blob_places SET place = ? WHERE id = ? AND place = ? AND gone = 0", target.place, id, from.info.id);
      if (flipped.rowsWritten === 0) {
        return false;
      }
      this.#storage.sql.exec(
        "INSERT INTO home_blob_places (id, place, gone) VALUES (?, ?, 1) ON CONFLICT (id) DO NOTHING",
        `${from.info.id}/${id}`,
        from.info.id,
      );
      return true;
    });
    if (!stillThere) {
      // The blob was deleted while it was copied: the copy is one nothing names.
      await target.volume.delete(nameOf(id));
      return "skipped";
    }
    if ((await from.volume.delete(nameOf(id))).ok) {
      this.#storage.sql.exec("DELETE FROM home_blob_places WHERE id = ?", `${from.info.id}/${id}`);
    }
    return "moved";
  }

  /** Writes a copy to a place that is not the one leaving: a bucket with room, else the disk. */
  async #target(
    id: string,
    bytes: Uint8Array,
    digest: Uint8Array,
    except: string,
  ): Promise<{ readonly place: string | undefined; readonly volume: Volume } | undefined> {
    for (const entry of await this.#open(bytes.length, except)) {
      entry.triedAt = this.#now();
      if (await written(entry.volume, nameOf(id), bytes, digest)) {
        return { place: entry.info.id, volume: entry.volume };
      }
    }
    if (this.#disk !== undefined && !diskLow(this.#storage.kv) && (await written(this.#disk, nameOf(id), bytes, digest))) {
      return { place: undefined, volume: this.#disk };
    }
    return undefined;
  }

  async #emptied(place: string): Promise<void> {
    try {
      const response = await this.#keeper?.fetch(`${KEEPER}/place/${place}/emptied`, { method: "POST", signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
      await response?.body?.cancel().catch(() => undefined);
      if (response?.status === 204) {
        this.#entries.delete(place);
      }
    } catch {
      // The next notice asks again.
    }
  }

  #row(id: string): Row | undefined {
    const row = this.#storage.sql.exec("SELECT id, place, gone FROM home_blob_places WHERE id = ?", id).toArray()[0];
    return row === undefined ? undefined : { id: String(row.id), place: String(row.place), gone: Number(row.gone) === 1 };
  }

  /**
   * What the places hold, for the usage answer (`places` of the `drive_places` capability): this computer's disk and each bucket. None while no bucket is
   * listed, so a home without one answers as it always did.
   */
  async usage(): Promise<readonly DrivePlace[]> {
    await this.refresh();
    if (this.#entries.size === 0) {
      return [];
    }
    const disk = Number(
      this.#storage.sql
        .exec(
          "SELECT COALESCE(SUM(b.size), 0) AS used FROM home_blobs b WHERE b.deleted_idem IS NULL AND NOT EXISTS (SELECT 1 FROM home_blob_places p WHERE p.id = b.id)",
        )
        .one().used,
    );
    const places: DrivePlace[] = [{ id: DISK_PLACE, kind: "disk", role: "store", used: disk, capacity: disk + Math.floor(this.#free), state: "ready" }];
    for (const entry of this.#entries.values()) {
      const space = await entry.volume.space();
      const state = entry.info.leaving ? "leaving" : stateOf(space.state);
      places.push({
        id: entry.info.id,
        kind: "s3",
        role: "store",
        used: this.usedBy(entry.info.id),
        capacity: entry.info.capacity,
        state,
        name: entry.info.name,
      });
    }
    return places;
  }
}
