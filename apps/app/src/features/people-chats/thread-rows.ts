/**
 * A chat's rows as the list draws them, worked out from what the chat holds and nothing else: the time over a stretch, the room above a row, which bubble
 * keeps its tail corner and what stands under an own message. A row that draws as it did is the very object it was, so of a thousand rows a new message draws
 * the one that came and the one it follows (`createThreadRows`, thread-rows.test.ts).
 */
import type { ChatRow, QuietRow, WordsRow } from "@/core/chats/face";
import { gapOfRun } from "@/features/chat/row-gap";
import { stampsBefore } from "@/features/chat/stamps";
import type { UserItem } from "@/features/chat/store";
import { stretchTime } from "./chat-words";

/** A row of the chat, in the shape the shared list takes: it reads the id, and the words for the height it guesses. */
export interface ThreadItem extends UserItem {
  readonly row: ChatRow;
}

/** The same row with everything around it. */
export interface LaidItem extends ThreadItem {
  /** The time over it, where it begins a stretch. */
  readonly stamp: string | undefined;
  /** The room above it (pt), and none above the first; a time over it takes its own (`topOf`). */
  readonly gap: number;
  readonly isFirst: boolean;
  /** It is the last bubble of its run: the tail corner is its alone. */
  readonly tail: boolean;
  /** What became of it is said under it. */
  readonly under: boolean;
}

const atOf = (row: ChatRow): number | undefined => ("at" in row ? row.at : undefined);
const stateOf = (row: ChatRow | undefined): WordsRow["state"] => (row?.is === "words" ? row.state : undefined);
/** A line between two messages, and no message itself. */
export const isQuiet = (row: ChatRow): row is QuietRow => row.is === "missing" || row.is === "differs";

/** Whether the state of `row` is said under it: of several that wait one after another, under the last alone; each that didn't go says so itself. */
function saysUnder(row: ChatRow, next: ChatRow | undefined): boolean {
  const state = stateOf(row);
  if (state === undefined || state === "sending") return false;
  return state === "failed" || state !== stateOf(next);
}

/** When the newest row before `index` was written: a quiet line has no time of its own and starts no stretch. */
function timeBefore(rows: readonly ThreadItem[], index: number): number | undefined {
  for (let at = index - 1; at >= 0; at -= 1) {
    const time = atOf((rows[at] as ThreadItem).row);
    if (time !== undefined) return time;
  }
  return undefined;
}

/** Whether `next` goes on with the run `row` is in: one person's bubbles, nothing said between them. */
function goesOn(row: ChatRow, next: ChatRow | undefined, before: number | undefined): boolean {
  if (next === undefined || isQuiet(row) || isQuiet(next) || row.mine !== next.mine || saysUnder(row, next)) return false;
  return !stampsBefore(before, atOf(next) ?? 0);
}

/** One row with the rows around it, `now` for the day in its time. */
export function layRow(rows: readonly ThreadItem[], index: number, now: number): LaidItem {
  const item = rows[index] as ThreadItem;
  const { row } = item;
  const at = atOf(row);
  const before = timeBefore(rows, index);
  const above = rows[index - 1]?.row;
  const next = rows[index + 1]?.row;
  const stamp = at !== undefined && stampsBefore(before, at) ? stretchTime(at, now, before) : undefined;
  return {
    ...item,
    stamp,
    gap: above === undefined ? 0 : gapOfRun(goesOn(above, row, before)),
    isFirst: above === undefined,
    tail: !goesOn(row, next, at ?? before),
    under: saysUnder(row, next),
  };
}

function sameRow(a: ChatRow, b: ChatRow): boolean {
  if (a === b) return true;
  if (a.is !== b.is || a.key !== b.key || a.mine !== b.mine || atOf(a) !== atOf(b)) return false;
  if (a.is === "words" && b.is === "words") {
    return a.words === b.words && a.state === b.state && a.answers?.key === b.answers?.key && a.answers?.words === b.answers?.words;
  }
  return !("many" in a || "many" in b) || (a as { many?: boolean }).many === (b as { many?: boolean }).many;
}

export interface ThreadRows {
  /** The chat's rows as the list's, the ones that are as they were the very objects they were. */
  items(rows: readonly ChatRow[]): ThreadItem[];
  /** The rows on show with what is around them, each the object it was while it draws the same. */
  lay(items: readonly ThreadItem[], now: number): LaidItem[];
}

export function createThreadRows(): ThreadRows {
  let known = new Map<string, ThreadItem>();
  let laid = new Map<string, LaidItem>();
  return {
    items(rows) {
      const next = new Map<string, ThreadItem>();
      const items = rows.map((row) => {
        const was = known.get(row.key);
        const item =
          was !== undefined && sameRow(was.row, row)
            ? was
            : ({ kind: "user", id: row.key, text: row.is === "words" ? row.words : "", at: atOf(row) ?? 0, row } satisfies ThreadItem);
        next.set(row.key, item);
        return item;
      });
      known = next;
      return items;
    },
    lay(items, now) {
      const next = new Map<string, LaidItem>();
      const rows = items.map((item, index) => {
        const fresh = layRow(items, index, now);
        const was = laid.get(item.id);
        const isSame =
          was !== undefined &&
          was.row === fresh.row &&
          was.stamp === fresh.stamp &&
          was.gap === fresh.gap &&
          was.isFirst === fresh.isFirst &&
          was.tail === fresh.tail &&
          was.under === fresh.under;
        const row = isSame ? was : fresh;
        next.set(item.id, row);
        return row;
      });
      laid = next;
      return rows;
    },
  };
}
