// The partition of a finished day (client protocol, rule 1047). A call that writes Journal items rests on everything it was shown (`provenanceOf`), so a day item
// can mark no reader only when every word its call was shown is clean by the reader's own test. That is decided here, by code, when the call is made: each turn of
// the day's record, and each item the day's units wrote, is tested by the Journal's one rule (`ItemsHost.outsideOf`, the strictest reader's), and the day is read in
// calls that are each shown one side. The model's own account of the turns it used is never what decides it.
import type { RecordTurn } from "@sylo/loop/journal-items";
import { readsOf } from "@sylo/loop/journal-items";
import type { ItemRead, JournalItem } from "@sylo/loop/journal-items-store";
import { markOf } from "@sylo/loop/journal-reads";
import type { ItemsHost } from "./journal-items-host.ts";
import { restsOf, type ShownRests } from "./journal-reading.ts";

/** One side of the day: the turns (still numbered as the day's) and the units' items a call is shown. */
export interface Side {
  readonly record: readonly RecordTurn[];
  readonly earlier: readonly JournalItem[];
}

/** The day split by what a task would be marked by: `clean` marks no reader, `touched` is everything else. */
export interface Partition {
  readonly clean: Side;
  readonly touched: Side;
}

/**
 * What a turn rests on, as the item of a unit written from it alone would (`restsOf`): a conversation's turn by the exact numbers of the messages it was read from
 * (each as a range of one, so a reply noted anywhere inside is found and a gap is not claimed), a task's by its run and the messages that reached it, and a turn from
 * anywhere else by its source.
 */
export function restsOfTurn(turn: RecordTurn): ShownRests {
  const thread = turn.source?.thread;
  const seqs = turn.seqs ?? [];
  const exact = seqs.map((seq) => ({ lo: seq, hi: seq, ...(thread === undefined ? {} : { thread }) }));
  if (turn.unit.startsWith("chat:")) {
    // A turn that names no messages cannot be tested against the noted replies: its read has no range, and a read with none is outside (`restsOf`).
    const reads: ItemRead[] =
      seqs.length === 0
        ? [{ unit: turn.unit, ...(thread === undefined ? {} : { thread }) }]
        : seqs.map((seq) => ({ unit: turn.unit, ...(thread === undefined ? {} : { thread }), lo: seq, hi: seq }));
    return restsOf([{ source: turn.source, reads, scope: "unit" }]);
  }
  // A task's turn rests on its run, and on the messages that reached it (they are tested as ranges too, as a conversation's are).
  const rests = restsOf([{ source: turn.source, reads: readsOf([turn]).reads, scope: "unit" }]);
  return { ...rests, ranges: [...rests.ranges, ...exact] };
}

/** Whether `ask` says the lines resting on `rests` would mark a reader; a host that throws marks it. */
function marks(outsideOf: ItemsHost["outsideOf"], rests: () => ShownRests): boolean {
  try {
    return outsideOf(rests());
  } catch {
    return true;
  }
}

/**
 * Splits the day's record and the units' items into the side a call may be shown to write items that mark no reader, and the rest. Anything that cannot be
 * classified is touched. Turns keep the day's numbering, and each side keeps the day's order.
 */
export function partitionDay(record: readonly RecordTurn[], earlier: readonly JournalItem[], outsideOf: ItemsHost["outsideOf"]): Partition {
  const cleanTurns: RecordTurn[] = [];
  const touchedTurns: RecordTurn[] = [];
  for (const turn of record) {
    (marks(outsideOf, () => restsOfTurn(turn)) ? touchedTurns : cleanTurns).push(turn);
  }
  const cleanItems: JournalItem[] = [];
  const touchedItems: JournalItem[] = [];
  for (const item of earlier) {
    (marks(outsideOf, () => restsOf([markOf(item)])) ? touchedItems : cleanItems).push(item);
  }
  return { clean: { record: cleanTurns, earlier: cleanItems }, touched: { record: touchedTurns, earlier: touchedItems } };
}
