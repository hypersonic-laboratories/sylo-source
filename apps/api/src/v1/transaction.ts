import type pg from "pg";
import { type Answer, refusal } from "./answers.ts";
import type { ChainCache, StoredChain } from "./chains.ts";

/**
 * Runs `run` in one transaction holding the user's row, which every write and every read under an intent takes, so one user's writes, log
 * appends and budget charges go one at a time and each one's checks see what it applies to (rules 39, 58, 59 and 70). It commits when `run`
 * answers 200, and rolls back a refusal, so a refused request changes nothing. A chain is taken only inside it, never the row inside a chain's
 * use, and a chain's turn only with a connection in hand (`ChainCache.with`), so neither waits on the other. A request that waited for the row
 * while the purge deleted the user (rule 121, step 3) finds none: its token was the purged user's, so it is refused `unauthenticated`, as one
 * sent after the purge is, and runs nothing.
 */
export async function asUser(pool: pg.Pool, userId: string, run: (client: pg.PoolClient) => Promise<Answer>): Promise<Answer> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const held = await client.query("SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [userId]);
    const answer = held.rows.length === 0 ? refusal("unauthenticated") : await run(client);
    await client.query(answer.status === 200 ? "COMMIT" : "ROLLBACK");
    return answer;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Runs `use` with the user's chain as stored, which every user with an account has and which every request that got here passed. */
export function withChain<T>(chains: ChainCache, db: Pick<pg.Pool, "query">, userId: string, use: (chain: StoredChain) => Promise<T> | T): Promise<T> {
  return chains.with(db, userId, async (held) => {
    if (held === undefined || !held.ok) {
      throw new Error("a user's stored chain is missing or refused where a check before passed on it");
    }
    return use(held.chain);
  });
}

/**
 * Rule 234's one order of locks, for every act that makes or deletes a contact row or a contact card: first invite rows, in increasing order
 * of invite id (their bytes), then user rows, in increasing order of user id (its characters, which are base64url, so code units and bytes
 * order alike), and never a row of either kind after one that comes later. A transaction's `Locks` refuses, by throwing, to take rows out of
 * that order, so no set of these acts waits in a circle. Each call holds the rows it names that exist, and answers which.
 */
export class Locks {
  readonly #client: pg.PoolClient;
  #lastInvite: Buffer | undefined;
  #lastUser: string | undefined;

  constructor(client: pg.PoolClient) {
    this.#client = client;
  }

  /** Holds the invite rows with these ids, lowest first. Only before any user row, and above any invite row held already. */
  async invites(ids: readonly Uint8Array[]): Promise<void> {
    const sorted = [...new Map(ids.map((id) => [Buffer.from(id).toString("hex"), Buffer.from(id)])).values()].sort(Buffer.compare);
    const lowest = sorted[0];
    if (lowest === undefined) {
      return;
    }
    if (this.#lastUser !== undefined || (this.#lastInvite !== undefined && Buffer.compare(lowest, this.#lastInvite) <= 0)) {
      throw new Error("an invite row taken out of rule 234's order of locks");
    }
    await this.#client.query("SELECT id FROM api.invites WHERE id = ANY($1::bytea[]) ORDER BY id FOR UPDATE", [sorted]);
    this.#lastInvite = sorted.at(-1);
  }

  /** Holds the user rows with these ids, lowest first, and answers the ids held: a user the purge deleted has none. Only above any held. */
  async users(ids: readonly (string | undefined)[]): Promise<ReadonlySet<string>> {
    const sorted = [...new Set(ids.filter((id): id is string => id !== undefined))].sort(byCodeUnits);
    const lowest = sorted[0];
    if (lowest === undefined) {
      return new Set();
    }
    if (this.#lastUser !== undefined && lowest <= this.#lastUser) {
      throw new Error("a user row taken out of rule 234's order of locks");
    }
    const { rows } = await this.#client.query('SELECT id FROM api.users WHERE id = ANY($1::text[]) ORDER BY id COLLATE "C" FOR UPDATE', [sorted]);
    this.#lastUser = sorted.at(-1);
    return new Set(rows.map((row: { id: string }) => row.id));
  }
}

function byCodeUnits(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

/**
 * Runs `run` in one transaction that takes its rows through `Locks` alone, in rule 234's order, and holds no row before `run` asks for it.
 * It commits when `run` answers 200, and rolls back a refusal, so a refused request changes nothing. `run` holds the user's own row among
 * the user rows it takes, and answers `unauthenticated` where it is gone (the purge deleted the user), as `asUser` does.
 */
export async function inLockOrder(pool: pg.Pool, run: (client: pg.PoolClient, locks: Locks) => Promise<Answer>): Promise<Answer> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const answer = await run(client, new Locks(client));
    await client.query(answer.status === 200 ? "COMMIT" : "ROLLBACK");
    return answer;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Runs `read` in one read-only snapshot of the database: what it reads is as of one moment, whatever is stored meanwhile, and it holds no row. */
export async function inSnapshot<T>(pool: pg.Pool, read: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await read(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** The user id that holds `account`, read holding nothing, or undefined for an account the backend doesn't hold. */
export async function userIdOf(db: Pick<pg.Pool, "query">, account: Uint8Array): Promise<string | undefined> {
  const { rows } = await db.query("SELECT id FROM api.users WHERE account = $1", [account]);
  return (rows[0] as { id?: string } | undefined)?.id;
}
