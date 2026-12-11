// Holds that wake the chat (client protocol, rules 1033 and 1034; the commands spec, rule 232). A hold that is due, because its time came or because the task it
// waited for finished well, is handed to the conversation as an outcome, which starts an ordinary turn in the hold's own chat: the person's whole history window,
// their autonomy level and gates, exactly as when a task's result is told. Nothing is stored for it: the words the turn reads are built here, from the rows as they
// are at the moment a turn takes it, so what the person asked to be told "at that moment" is what is true at that moment and not when they asked.
import type { HoldRow } from "@sylo/protocol/work-ledger";
import { agoWords } from "@sylo/protocol/work-ledger-text";
import type { OutcomeInbox, TurnOutcome } from "./turns.ts";

/** A hold that fell due this long ago and was never woken (the object was down, a turn never took it) is left to the board, as it was before holds woke anything. */
export const WAKE_STALE_MS = 24 * 3_600_000;

/** What the inbox needs of the desk that owns the rows. */
export interface WakeSource {
  /** The due holds not yet woken and not marked `outside`, oldest first, as of now: the desk flips a hold whose time has come and skips what it may not offer. */
  due(): Promise<readonly HoldRow[]>;
  /** The board of `thread` as it stands now (the digest the person's next message would be sent), or undefined when the ledger can't be read. */
  board(thread: string | undefined): Promise<string | undefined>;
  /** Stamps the holds `ids` as woken at `at` (or clears the stamp), if they are still there. Returns the ids that were. */
  stamp(ids: readonly string[], at: number | undefined): Promise<readonly string[]>;
  readonly now: () => number;
}

/** The number a hold's outcome carries: `h3` is 3, `h3`'s alone in the hold inbox. */
const numberOf = (row: HoldRow): number => Number(row.id.slice(1));
const idOf = (n: number): string => `h${n}`;

/** When a due hold fell due: its time, else the moment its task ended (the row was last written then). */
const dueAt = (row: HoldRow): number => row.wake ?? row.updated;

/**
 * The words a turn reads for a due hold, built when the turn takes it. The hold's own words are the person's (a hold set from outside words is never set or
 * offered); the board that follows holds no outside word.
 */
export function wakeText(row: HoldRow, now: number, board: string | undefined): string {
  const why = row.after === undefined ? `its time came ${agoWords(now - (row.wake ?? row.updated))}` : `its task ${row.after} finished`;
  const head = `Hold ${row.id} is due now (${why}). They asked: when ${JSON.stringify(row.until)}, then ${JSON.stringify(row.todo)}. Do it now from what is true now: anything said when it was set may be out of date. The board below is as of this moment. Then close it: sylo ledger close --id ${row.id}.`;
  return board === undefined ? head : `${head}\n${board}`;
}

/** The hold inbox: due holds as outcomes, once each (a woken hold is stamped and never offered again). */
export class HoldWakes implements OutcomeInbox {
  readonly #source: WakeSource;

  constructor(source: WakeSource) {
    this.#source = source;
  }

  async pending(): Promise<readonly TurnOutcome[]> {
    const rows = await this.#source.due();
    const now = this.#source.now();
    const out: TurnOutcome[] = [];
    for (const row of rows) {
      out.push({
        id: numberOf(row),
        text: wakeText(row, now, await this.#source.board(row.thread)),
        at: dueAt(row),
        ...(row.thread === undefined ? {} : { thread: row.thread }),
        command: `sylo ledger show --id ${row.id}`,
      });
    }
    return out;
  }

  async consume(ids: readonly number[]): Promise<void> {
    await this.#source.stamp(ids.map(idOf), this.#source.now());
  }

  async restore(ids: readonly number[]): Promise<readonly number[]> {
    const back = await this.#source.stamp(ids.map(idOf), undefined);
    return back.map((id) => Number(id.slice(1)));
  }
}
