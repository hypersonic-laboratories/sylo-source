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
