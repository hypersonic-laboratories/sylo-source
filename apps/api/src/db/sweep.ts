import type pg from "pg";

/** The most rows one statement of a sweep deletes: a backlog goes in short statements, none holding many row locks for long. */
export const SWEEP_BATCH = 5000;

/**
 * Runs `statement`, a DELETE of at most `$2` rows that `$1` selects, until one deletes fewer than a batch. Answers how many rows went.
 * Each statement commits on its own, so a sweep cut short keeps what it did and the next one carries on.
 */
export async function deleteInBatches(db: Pick<pg.Pool, "query">, statement: string, before: number): Promise<number> {
  let deleted = 0;
  for (;;) {
    const { rowCount } = await db.query(statement, [before, SWEEP_BATCH]);
    deleted += rowCount ?? 0;
    if ((rowCount ?? 0) < SWEEP_BATCH) {
      return deleted;
    }
  }
}
