// What a relay holds of a move to a computer until the computer takes it (the home spec, rules 52 and 54; the client protocol, rule 960): the
// tail, the cloud Sylo's whole storage as it stood when it pinned the head that named the computer, as a package's parts sealed to `core`
// (ciphertext the relay can't open) beside the manifest and the activation that signed it; and the pointer of the move's newest box backup in
// the edge's store, sealed by the box to `workspace`. The runtime asks for both a piece at a time over its tunnel. Nothing here is a key or
// plaintext of the person's, and none of it is logged but counts.
import { MAX_MOVE_PIECE_BYTES } from "./frames.ts";

/** The relay's table of a tail's parts, in pieces of at most a row's 1 MiB; the relay's own, never a package's. */
export const TAIL_TABLE = "relay_tail";
const TAIL_SCHEMA = "CREATE TABLE IF NOT EXISTS relay_tail (part INTEGER NOT NULL, piece INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (part, piece))";
/** A row's piece: the most a data message carries, so a piece asked for at its start is one row. */
export const TAIL_PIECE_BYTES = MAX_MOVE_PIECE_BYTES;

/** The relay's record of a tail: its manifest and package (b64u), the activation that signed it (b64u), and each part's size. */
export interface HeldTail {
  readonly manifest: string;
  readonly package: string;
  readonly activation?: string;
  readonly sizes?: readonly number[];
}

/** The move's newest box backup in the edge's store (the browser-box spec, rule 180): its object's key, its id and its whole size. */
export interface HeldBox {
  readonly key: string;
  readonly backup: string;
  readonly size: number;
}

/** The edge's store of box backups, as the relay reads and deletes one. */
export interface BoxStore {
  read(key: string, offset: number, length: number): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
}

/** A piece answered, or why not (rules 52 and 54). */
export type Piece = { readonly ok: true; readonly size: number; readonly bytes: Uint8Array } | { readonly ok: false; readonly code: string };

/** Writes one of the tail's parts into the relay's table, in pieces, replacing any of that part before: the export sends the parts one at a
 * time, so the tail is never held whole. */
export function storeTailPart(storage: DurableObjectStorage, part: number, bytes: Uint8Array): void {
  const sql = storage.sql;
  sql.exec(TAIL_SCHEMA);
  storage.transactionSync(() => {
    sql.exec(`DELETE FROM ${TAIL_TABLE} WHERE part = ?`, part);
    for (let piece = 0; piece * TAIL_PIECE_BYTES < bytes.length; piece += 1) {
      sql.exec(
        `INSERT INTO ${TAIL_TABLE} (part, piece, bytes) VALUES (?, ?, ?)`,
        part,
        piece,
        bytes.subarray(piece * TAIL_PIECE_BYTES, (piece + 1) * TAIL_PIECE_BYTES),
      );
    }
  });
}

/** The tail's part `part` from `offset`, one piece at most (rule 52): `no_tail`, `no_part` past the last, `out_of_range` at or past its size. */
export function tailPiece(storage: DurableObjectStorage, tail: HeldTail | undefined, part: number, offset: number): Piece {
  const sizes = tail?.sizes;
  if (tail === undefined || sizes === undefined) {
    return { ok: false, code: "no_tail" };
  }
  const size = sizes[part];
  if (size === undefined) {
    return { ok: false, code: "no_part" };
  }
  if (offset >= size) {
    return { ok: false, code: "out_of_range" };
  }
  const first = Math.floor(offset / TAIL_PIECE_BYTES);
  const sql = storage.sql;
  sql.exec(TAIL_SCHEMA);
  const rows = sql.exec(`SELECT piece, bytes FROM ${TAIL_TABLE} WHERE part = ? AND piece IN (?, ?) ORDER BY piece`, part, first, first + 1).toArray();
  const joined = new Uint8Array(rows.reduce((sum, row) => sum + new Uint8Array(row.bytes as ArrayBuffer).length, 0));
  let at = 0;
  for (const row of rows) {
    const bytes = new Uint8Array(row.bytes as ArrayBuffer);
    joined.set(bytes, at);
    at += bytes.length;
  }
  const from = offset - first * TAIL_PIECE_BYTES;
  const bytes = joined.subarray(from, Math.min(joined.length, from + TAIL_PIECE_BYTES, size - first * TAIL_PIECE_BYTES));
  return bytes.length === 0 ? { ok: false, code: "no_tail" } : { ok: true, size, bytes };
}

/** Deletes every piece of the tail the relay held. */
export function dropTailParts(storage: DurableObjectStorage): void {
  const sql = storage.sql;
  sql.exec(TAIL_SCHEMA);
  sql.exec(`DELETE FROM ${TAIL_TABLE}`);
}

/** The box backup from `offset`, one piece at most, and never past its stored size (rule 54). */
export async function boxPiece(store: BoxStore | undefined, box: HeldBox | undefined, offset: number): Promise<Piece> {
  if (store === undefined || box === undefined) {
    return { ok: false, code: "no_box" };
  }
  if (offset >= box.size) {
    return { ok: false, code: "out_of_range" };
  }
  const length = Math.min(TAIL_PIECE_BYTES, box.size - offset);
  const bytes = await store.read(box.key, offset, length);
  return bytes === undefined || bytes.length === 0 ? { ok: false, code: "no_box" } : { ok: true, size: box.size, bytes: bytes.subarray(0, length) };
}

/** The edge's bucket of box backups as the relay reads one, by ranges. */
export function bucketBoxStore(bucket: R2Bucket): BoxStore {
  return {
    read: async (key, offset, length) => {
      const object = await bucket.get(key, { range: { offset, length } });
      return object === null ? undefined : new Uint8Array(await object.arrayBuffer());
    },
    delete: (key) => bucket.delete(key),
  };
}
