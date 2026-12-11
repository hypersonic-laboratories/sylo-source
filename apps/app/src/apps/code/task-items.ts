/**
 * A background task's lines as the chat's own items: a conversation between the one who gave the task its brief and the task's own worker. The brief is the
 * person's bubble (the first row, delivered); the worker's words are the faint bubbles; each run of its calls, with what they returned, is one folded row between
 * them (the chat's Work Ledger: "Worked · 6 steps · on your Mac", a press opens it). The rows are the thread's (./items.ts `itemsOf` over ./model.ts `foldLines`),
 * so a task is read, drawn and kept as a session's thread is; what is task's own is only where its lines begin and the brief that leads them.
 *
 * A host line is one block or several joined by a line feed ("says: Now wait on CI\nuses Bash: sleep 5"): `partsOf` splits it into its says, uses and returned parts.
 * A row is keyed by the number of its line in the host's count (the brief: `e0-0`), so lines read in above never change the key of a row that is already shown.
 *
 * Pure: what the clock says goes in through `Stamps`.
 */
import { t } from "@lingui/core/macro";
import type { ChatItem } from "@/features/chat/store";

import { type HarnessId, type Piece, parseHostBlock } from "./harness";
import { createStamps, itemsOf, type Stamps } from "./items";
import { foldLines, splitBlocks, type ThreadRow } from "./model";
import { briefAndLines, type TaskShown } from "./task-lines";

/** The prefix of the key a turn's end has in the stamps (./items.ts). */
const ENDED = "end:";

/** The turns each task page has seen open (running), by its stamps: a turn that ends while it is watched has just finished, one first seen already ended has not. */
const watched = new WeakMap<Stamps, Set<string>>();

/** The key of the brief's row: the first line of the task, held apart from the window until the window reaches it. */
export const BRIEF_KEY = "e0-0";

/** One host line's parts, in the order they were written: what was said to the worker, what it says, the calls it makes, what they returned. */
export function partsOf(line: string): Piece[] {
  return splitBlocks(line).flatMap((block) => {
    const piece = parseHostBlock(block);
    return piece === undefined ? [] : [piece];
  });
}

export interface TaskItemsInput {
  readonly window: TaskShown;
  /** Line 1, read from the start, when the window does not hold it. */
  readonly brief: string | undefined;
  readonly harness: HarnessId;
  /** The task is going: its newest turn is still being written. */
  readonly going: boolean;
  readonly stamps: Stamps;
}

/**
 * The rows of a task, shaped so that every row keeps its key when more lines are read above:
 *   - a run of calls is its own row, folded: it ends where the worker next speaks (a `done` row closes its turn, so the words after it are a row of their own,
 *     keyed by their own line, and not the folded run's last word);
 *   - when lines lie above, a run the window begins in the middle of is left out while anything follows it: it would be drawn short, and keyed by a line that
 *     is not the run's first, so the page above would change the key of the first row on screen. It is drawn whole once that page is in.
 */
export function shapeRows(rows: readonly ThreadRow[], hasEarlier: boolean, from: number): ThreadRow[] {
  const out: ThreadRow[] = [];
  rows.forEach((row, i) => {
    if (hasEarlier && i === from && row.kind === "steps" && i < rows.length - 1) return;
    out.push(row);
    const next = rows[i + 1];
    if (row.kind === "steps" && next !== undefined && next.kind !== "steps") out.push({ kind: "done", key: `${row.key}-end`, ok: true, text: t`Worked` });
  });
  return out;
}

/** The task's rows, oldest first: the brief, then the worker's words, and each run of its calls as one row between them. */
export function taskItems({ window, brief, harness, going, stamps }: TaskItemsInput): ChatItem[] {
  const held = briefAndLines(window, brief);
  // a task's lines are whole: words that end a run are not being written (no fade-in), and a call that has not returned is a step still running (`busy`)
  const rows = foldLines(held.lines, {
    harness,
    working: false,
    busy: going,
    from: held.top,
    ...(held.brief === undefined ? {} : { earlier: [held.brief], earlierFrom: 0 }),
  });
  const items = itemsOf(shapeRows(rows, window.hasEarlier, held.brief === undefined ? 0 : 1), { state: going ? "working" : "ended", stamps, tools: true });
  // a turn written now is watched: when it ends, it ends now (`stampsFor`)
  if (going) {
    const open = watched.get(stamps);
    // (the typing dots and a note are turns of their own, not the one being written)
    const last = items.findLast((item) => item.kind === "assistant" && item.id !== "typing" && !item.id.startsWith("note:"));
    if (open !== undefined && last !== undefined) open.add(last.id);
  }
  // what was said to the task has reached it
  return items.map((item) => (item.kind === "user" && item.id === BRIEF_KEY ? { ...item, receipt: "delivered" as const } : item));
}

/**
 * The time each row keeps: every line held when the task was opened is history (it plays no arrival); lines that come after it arrive. A turn the host never closed
 * ends with the task (./items.ts keys that end `end:<turn>`): it ends NOW only if this page watched it run. A task that was over when its page was opened ended long
 * ago, and its Work Ledger's receipt is there already, not rising in as if the task had just finished (the page was blank for that rise's delay and length).
 */
export function stampsFor(baseline: number, now: () => number = Date.now): Stamps {
  const historyAt = now() - 60_000;
  const base = createStamps(now, baseline, historyAt);
  const open = new Set<string>();
  const ended = new Map<string, number>();
  const stamps: Stamps = {
    historyAt,
    seen(key) {
      if (!key.startsWith(ENDED)) return base.seen(key);
      let at = ended.get(key);
      if (at === undefined) {
        at = open.has(key.slice(ENDED.length)) ? base.seen(key) : historyAt;
        ended.set(key, at);
      }
      return at;
    },
    grew: base.grew,
  };
  watched.set(stamps, open);
  return stamps;
}
