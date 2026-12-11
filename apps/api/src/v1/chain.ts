import type pg from "pg";
import * as z from "zod";

type Queryable = Pick<pg.Pool, "query">;

export interface StoredHead {
  readonly seq: number;
  readonly id: Uint8Array;
  readonly head: Uint8Array;
}

const headRow = z.strictObject({ seq: z.int(), id: z.instanceof(Uint8Array), head: z.instanceof(Uint8Array) });

/** A user's whole chain of heads, from the genesis, as stored: what a request proof is checked against (rule 86). */
export async function chainOf(db: Queryable, userId: string): Promise<Uint8Array[]> {
  const { rows } = await db.query("SELECT seq, id, head FROM api.bundle_heads WHERE user_id = $1 ORDER BY seq", [userId]);
  return rows.map((row: unknown) => new Uint8Array(headRow.parse(row).head));
}

/** The head with the highest `seq` the backend stores for a user (the spec's newest head), if any. */
export async function newestHead(db: Queryable, userId: string): Promise<StoredHead | undefined> {
  const { rows } = await db.query("SELECT seq, id, head FROM api.bundle_heads WHERE user_id = $1 ORDER BY seq DESC LIMIT 1", [userId]);
  return rows.length === 0 ? undefined : headRow.parse(rows[0]);
}

/** The head stored at one `seq`, if any. */
export async function headAt(db: Queryable, userId: string, seq: number): Promise<StoredHead | undefined> {
  const { rows } = await db.query("SELECT seq, id, head FROM api.bundle_heads WHERE user_id = $1 AND seq = $2", [userId, seq]);
  return rows.length === 0 ? undefined : headRow.parse(rows[0]);
}
