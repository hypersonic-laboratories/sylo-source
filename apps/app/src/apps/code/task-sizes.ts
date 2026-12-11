/**
 * The heights a task's rows were drawn at, kept for the next time its page opens. A list that opens with rows it has not measured draws them at a guess (the chat's
 * `estimatedItemSize`), measures them, draws them again, and the chat's transcript keeps itself clear until no row has changed its height for a beat (`SETTLE_QUIET_MS`
 * in features/chat/Transcript.tsx): a task page seen before, whose lines are in memory in the first frame (./useTaskLines.ts), was still blank for that long. With every
 * row's height known when it is drawn (Legend List's `getFixedItemSize`, the `knownSize` the transcript takes) no row changes size, and the list is at its end, and shown,
 * in its first layout. The heights are a hint for that first frame and no more: Legend List trusts a fixed size, neither measuring the row nor reading its layout
 * again, so the transcript lets them go once the list is shown (`onShown`) and the list measures every row (TaskTranscript.tsx).
 *
 * One shelf a task, a window width and a text size (a task's rows are as tall as the width lets their words wrap, and the text size makes their lines), the newest `MEMORY_SHELVES` of them, by the key the row has in
 * the list (features/chat/held-rows.ts `rowKey`: the first row's is its own). A row's key is its line number in the host's count, so the same line is the same row
 * whenever the task is opened; the heights are the screen's own numbers and hold nothing a task said.
 */

/** The tasks whose heights are kept (as many as the lines kept in memory: ./useTaskLines.ts `MEMORY_TASKS`). */
export const MEMORY_SHELVES = 8;
/** The most rows whose heights go to the device with a task's lines (a slot keeps 400 lines, a line is at most two rows). */
export const KEEP_TASK_SIZES = 800;

/** What the device keeps of a shelf: the window width and the text size (`fontScale`) the heights are for (rounded) and the height of each row by its key in the list. */
export interface KeptSizes {
  readonly w: number;
  readonly f: number;
  readonly h: Readonly<Record<string, number>>;
}

/** The thread a task's page is, as the transcript and the heights name it. */
export const threadOf = (sessionKey: string, task: string): string => `${sessionKey}:${task}`;

const shelves = new Map<string, Map<string, number>>();

const scaleOf = (fontScale: number): number => Math.round(fontScale * 100) / 100;

/** The shelf of a task at a window width and a text size: another width wraps the words again and another text size makes other lines, so its heights are another set. */
export const shelfOf = (thread: string, width: number, fontScale: number): string => `${thread}@${Math.round(width)}x${scaleOf(fontScale)}`;

/** A row of the shelf was drawn at this height (the row's gap above it included: what the list measures). */
export function noteTaskRow(shelf: string, key: string, height: number): void {
  if (!(height > 0)) return;
  // as the list rounds what it measures
  const size = Math.floor(height * 8) / 8;
  let rows = shelves.get(shelf);
  if (rows === undefined) {
    rows = new Map();
  } else {
    shelves.delete(shelf);
  }
  rows.set(key, size);
  // the newest last: the oldest shelf beyond `MEMORY_SHELVES` is let go
  shelves.set(shelf, rows);
  if (shelves.size > MEMORY_SHELVES) {
    const oldest = shelves.keys().next().value;
    if (oldest !== undefined) shelves.delete(oldest);
  }
}

/** The height a row of the shelf was drawn at, when it was, as the list's `getFixedItemSize` reads it: undefined for a row never drawn, which the list measures. */
export function knownTaskRow(shelf: string, key: string): number | undefined {
  return shelves.get(shelf)?.get(key);
}

/** The heights of the shelf for the rows named (the newest `KEEP_TASK_SIZES` of them), as the device keeps them: none when no row of them was drawn. */
export function keptSizesOf(shelf: string, width: number, fontScale: number, keys: readonly string[]): KeptSizes | undefined {
  const rows = shelves.get(shelf);
  if (rows === undefined) return undefined;
  const h: Record<string, number> = {};
  let n = 0;
  for (let i = keys.length - 1; i >= 0 && n < KEEP_TASK_SIZES; i -= 1) {
    const height = rows.get(keys[i] as string);
    if (height === undefined) continue;
    h[keys[i] as string] = height;
    n += 1;
  }
  return n === 0 ? undefined : { w: Math.round(width), f: scaleOf(fontScale), h };
}

/** Puts the heights the device kept of a task on its shelf (the page that is opened finds them as if it had drawn them itself). */
export function seedTaskRows(thread: string, kept: KeptSizes): void {
  const shelf = shelfOf(thread, kept.w, kept.f);
  for (const [key, height] of Object.entries(kept.h)) noteTaskRow(shelf, key, height);
}

/** Whether two sets of kept heights are the same (nothing is written for a set the device already holds). */
export function sameSizes(a: KeptSizes | undefined, b: KeptSizes | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const keys = Object.keys(a.h);
  return a.w === b.w && a.f === b.f && keys.length === Object.keys(b.h).length && keys.every((key) => a.h[key] === b.h[key]);
}

/** Forgets every height (a sign-out, another account, Coding sessions turned off, and the tests start clean). */
export function forgetTaskSizes(): void {
  shelves.clear();
}
