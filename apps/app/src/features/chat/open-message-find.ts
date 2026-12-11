// Finding the message Chat was asked to open among the rows it holds, and the exact words to mark inside it (./open-message.ts).
import { rowHolds } from "./legacy-split";
import type { MessageTarget } from "./open-message-store";

/** A row of the transcript, as far as finding a message goes: your messages and your Sylo's carry the `seq` a link names. */
export type SeatedRow = { readonly kind: string; readonly seq?: number; readonly seqs?: readonly number[]; readonly id?: string };

/**
 * The index of the row holding the message at `seq` (a reply joined from old split messages holds each of its parts, ./legacy-split), or -1 when this device doesn't hold it. With `row`, the sample-data build's pretend
 * conversation, whose rows have no seq, names its row by id.
 */
export function rowFor(rows: readonly SeatedRow[], seq: number, row?: string): number {
  return rows.findIndex((one) => (one.kind === "user" || one.kind === "assistant") && (row === undefined ? rowHolds(one, { seq }) : one.id === row));
}

/**
 * Where the message is:
 * - `held`: among the rows, at `index`;
 * - `wait`: not yet, and the chat hasn't caught up with its history, so it may still arrive;
 * - `older`: not among the latest ones this device holds, so it is read in place around it.
 */
export type Placement = { readonly place: "held"; readonly index: number } | { readonly place: "wait" } | { readonly place: "older" };

export function placeTarget(rows: readonly SeatedRow[], target: MessageTarget, synced: boolean): Placement {
  const index = rowFor(rows, target.seq, target.row);
  if (index >= 0) return { place: "held", index };
  return synced ? { place: "older" } : { place: "wait" };
}

/** A stretch of a message's words: plain, or the quote to mark, and where it starts in them. */
export type Run = { readonly text: string; readonly marked: boolean; readonly start: number };

/** `text` cut into plain and marked runs: the first exact, case-sensitive match of `quote` is marked; with none, the words stay whole. */
export function markRuns(text: string, quote: string | undefined): Run[] {
  const at = quote ? text.indexOf(quote) : -1;
  if (!quote || at < 0) return [{ text, marked: false, start: 0 }];
  const runs: Run[] = [
    { text: text.slice(0, at), marked: false, start: 0 },
    { text: quote, marked: true, start: at },
    { text: text.slice(at + quote.length), marked: false, start: at + quote.length },
  ];
  return runs.filter((run) => run.text !== "");
}

/** Whether `quote` is in `text` to be marked. */
export function hasQuote(text: string, quote: string | undefined): boolean {
  return markRuns(text, quote).some((run) => run.marked);
}
