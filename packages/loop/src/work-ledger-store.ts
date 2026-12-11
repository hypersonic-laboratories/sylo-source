// Where the work ledger is kept (the client protocol, rules 1033 to 1035): one record for each ask, lane and hold, in this storage only and never in the
// outbox, sealed under the account's key. Every store implements it, the sealed one for an account and the plaintext one for local development, so
// the desk that writes rows and the command that reads them see one shape. What a store keeps in the clear is content-free: a row's id, its kind,
// whether it is open, the thread it was asked in, the numbers of the messages its words came from and two times; everything else is sealed with the row.
import { CLOSED_KEPT_DAYS, type LedgerRow, MAX_CLOSED_ROWS, MAX_OPEN_ROWS } from "@sylo/protocol/work-ledger";

export { CLOSED_KEPT_DAYS, MAX_CLOSED_ROWS, MAX_OPEN_ROWS };

/** How long a closed row is kept, in milliseconds. */
export const CLOSED_AGE_MS = CLOSED_KEPT_DAYS * 24 * 60 * 60_000;

/** A write the ledger turned away, with the plain reason the person's Sylo can say. */
export class LedgerRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerRefused";
  }
}

/**
 * The person's own words in the messages of `seqs` that still stand, in a line, or undefined when none does: what an ask is re-worded from when a message it
 * may have been paraphrased from is deleted (`withoutMessage`).
 */
export type SaidFrom = (seqs: readonly number[]) => Promise<string | undefined>;

export interface WorkLedgerStore {
  /**
   * Keeps `row` in the place of the row with its id, or as a new one. A new open row past `MAX_OPEN_ROWS` is refused with `LedgerRefused`. Closed
   * rows past their age or their cap are dropped, the oldest first. Needs the key.
   */
  put(row: LedgerRow, now: number): Promise<void>;
  /** The row with this id, or undefined. Needs the key. */
  get(id: string): Promise<LedgerRow | undefined>;
  /** Every open row, oldest first. Needs the key. */
  open(): Promise<readonly LedgerRow[]>;
  /** Up to `limit` closed rows of the chat `thread` (none for the main chat), newest closed first: a chat never reads another's, whatever the limit. Needs the key. */
  closed(limit: number, thread: string | undefined): Promise<readonly LedgerRow[]>;
  /** The next id of an ask (`a1`, `a2`, ...), a hold (`h1`, ...) a task's question (`q1`, ...) or a coding session on the person's computer (`c1`, ...); a number is never given twice. */
  nextId(kind: "ask" | "hold" | "question" | "coding"): Promise<string>;
  /**
   * Deletes every row asked in `thread`, and takes the words fed by the thread's messages out of every other row (as `eraseMessages`): a row in another
   * thread that copied them, by `--from` or a link, loses them too. The store knows the thread's messages from its transcript, so this is asked before the
   * transcript is erased (and again, harmlessly, if the erasure is tried again); `said` never reads a message of the thread. How many rows went or were cut.
   */
  eraseThread(thread: string, said: SaidFrom): Promise<number>;
  /**
   * Takes the words fed by message `seq` out of the ledger (`withoutMessage`): the rows that name it and the rows written in a window that held it. An ask or a
   * hold made from it goes, a line or an outcome written from it is cut out of the row that holds it, a lane loses its scope and files; an ask whose words only
   * may have been paraphrased from it is re-worded from `said`. Needs no key. How many rows went or were cut or re-worded.
   */
  eraseMessage(seq: number, said: SaidFrom): Promise<number>;
  /** `eraseMessage` for each of `seqs` in one step. */
  eraseMessages(seqs: readonly number[], said: SaidFrom): Promise<number>;
  /** Deletes every row. How many went. */
  clear(): Promise<number>;
  /** Deletes the rows `ids`, which need no key. How many went. */
  remove(ids: readonly string[]): Promise<number>;
  /** How many rows are open and how many closed, from the clear columns: no key needed. */
  counts(): Promise<{ readonly open: number; readonly closed: number }>;
}
