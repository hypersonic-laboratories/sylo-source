// Holds that wake the chat (client protocol, rules 1033 and 1034; the commands spec, rule 232). A hold that is due, because its time came or because the task it
// waited for finished well, is handed to the conversation as an outcome, which starts an ordinary turn in the hold's own chat: the person's whole history window,
// their autonomy level and gates, exactly as when a task's result is told. Nothing is stored for it: the words the turn reads are built here, from the rows as they
// are at the moment a turn takes it, so what the person asked to be told "at that moment" is what is true at that moment and not when they asked.
import type { HoldRow } from "@sylo/protocol/work-ledger";
import { agoWords } from "@sylo/protocol/work-ledger-text";
import type { OutcomeInbox, TurnOutcome } from "./turns.ts";

/** A hold offered this long after it fell due (every device was away, so no key was held) is put to the person as late, for them to say whether they still want it. */
export const WAKE_LATE_MS = 24 * 3_600_000;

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
  const [asked, close] = [
    `They asked: when ${JSON.stringify(row.until)}, then ${JSON.stringify(row.todo)}.`,
    `Then close it: sylo ledger close --id ${row.id}.`,
  ];
  const ago = agoWords(now - dueAt(row));
  if (now - dueAt(row) >= WAKE_LATE_MS) {
    const was = row.after === undefined ? `its time came ${ago}` : `its task ${row.after} finished ${ago}`;
    const late = `Hold ${row.id} was missed (${was}, and nothing could wake you then). ${asked} Tell them it was missed, and ask whether they still want it. Do it now without asking only where being late plainly changes nothing for them. The board below is as of this moment. ${close}`;
    return board === undefined ? late : `${late}\n${board}`;
  }
  const why = row.after === undefined ? `its time came ${ago}` : `its task ${row.after} finished`;
  const head = `Hold ${row.id} is due now (${why}). ${asked} Do it now from what is true now: anything said when it was set may be out of date. The board below is as of this moment. ${close}`;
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
    // One turn takes every due hold of a chat, so the board goes once, under the last of them.
    const last = new Map(rows.map((row) => [row.thread, row.id]));
    const out: TurnOutcome[] = [];
    for (const row of rows) {
      out.push({
        id: numberOf(row),
        text: wakeText(row, now, last.get(row.thread) === row.id ? await this.#source.board(row.thread) : undefined),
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
