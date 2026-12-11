/**
 * Where each of the person's messages was written, kept on the message's own transcript row (client protocol, rule 824): a short text of fixed names and
 * a host id, in the clear in both stores as the thread is, with nothing the person wrote or named. It lives and goes with its message, so a line never
 * drops while the message is in any thread's view, and the history a turn replays keeps one prefix for the model's cache.
 */

/** A transcript made before the line was kept has no column for it: it gets one, empty, once. Run at every start. */
export function addSentColumn(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(transcript)")
      .toArray()
      .some((column) => column.name === "sent")
  ) {
    sql.exec("ALTER TABLE transcript ADD COLUMN sent TEXT");
  }
}

/** The reads and writes of a message's line, on the transcript row of `seq`. */
export interface SentStore {
  /** Keeps `text` on the message `seq`. A message not kept takes nothing. */
  put(seq: number, text: string): void;
  /** What the message `seq` kept, or undefined when it kept nothing or is gone. */
  get(seq: number): string | undefined;
}

/** `SentStore` over a store's transcript table. */
export class TranscriptSent implements SentStore {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
  }

  put(seq: number, text: string): void {
    this.#sql.exec("UPDATE transcript SET sent = ? WHERE seq = ?", text, seq);
  }

  get(seq: number): string | undefined {
    const row = this.#sql.exec("SELECT sent FROM transcript WHERE seq = ?", seq).toArray()[0];
    return typeof row?.sent === "string" ? row.sent : undefined;
  }
}
