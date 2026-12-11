// How the devices' own diagnostic log is held to its caps (client protocol, rule 809), in the one table both stores name.

const BYTES_CHECK_EVERY = 25;

/** Drops what is past the log's age, then past its count, then past its bytes: the oldest first (rule 809). Both stores trim with it. */
export function trimClientLog(
  sql: SqlStorage,
  now: number,
  limits: { readonly ageMs: number; readonly entries: number; readonly bytes: number },
  written: { readonly firstSeq: number; readonly nextSeq: number },
): void {
  sql.exec("DELETE FROM client_logs WHERE at < ?", now - limits.ageMs);
  // Numbers are handed out one per entry and rows leave only from the oldest end, so the count cap is a primary-key range: it reads what it deletes.
  sql.exec("DELETE FROM client_logs WHERE seq <= ?", written.nextSeq - 1 - limits.entries);
  // The byte cap sums the whole table (every row read), so it runs when the numbers cross a multiple of BYTES_CHECK_EVERY, not on every append.
  if (Math.floor((written.firstSeq - 1) / BYTES_CHECK_EVERY) === Math.floor((written.nextSeq - 1) / BYTES_CHECK_EVERY)) {
    return;
  }
  sql.exec(
    "DELETE FROM client_logs WHERE seq <= (SELECT max(seq) FROM (SELECT seq, sum(bytes) OVER (ORDER BY seq DESC) AS total FROM client_logs) WHERE total > ?)",
    limits.bytes,
  );
}
