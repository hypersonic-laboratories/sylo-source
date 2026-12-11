/**
 * A background task's own lines as a window, and how pages join it. The host numbers a task's RAW lines from 1 and describes only some of them (a thinking-only
 * message, an attachment, a request record are numbers with no line; a message that says text and then calls is one number with several lines), and reads them a
 * page at a time: the newest page (`last`), the page that ends before a line (`before`), the lines after one (`after`). So the number of a line is never its place in
 * the window, and the count of lines held is never a number the host can be asked from.
 *
 * What is held is ONE contiguous run of the host's described lines, with three separate coordinates (the chat's thread keeps the same three, ./store.ts):
 *   - `top`: the key number of the first line, from which a row is keyed (./task-items.ts). Lines read above take it down by how many came, so no row changes its key.
 *   - `cursor`: the host's own `after` that reads what follows the last line held: the `cursor` its last page gave, never a count.
 *   - `cuts`: where pages joined, each `{ at: index, before: raw }`: the lines from index `at` on are all numbered `before` or more, so `before` reads the page that ends
 *     just above them. The first cut is at 0, and is what reads the page above the window; the rest are where the window may be cut short without losing where the
 *     page above lies (./task-kept.ts).
 *
 * A page joins only where it is exact by construction, never by a number guessed from a count: an `after` page is the lines after the cursor, so it goes on the end;
 * a `before` page is the lines before the first cut, so it goes on the front; a `last` page starts the window. A page the window did not ask for (it changed while the
 * read was out) joins nothing. The host's lines are therefore each held once, in the order it wrote them, however many raw lines lie between them.
 *
 * A sub-agent's first line is what was said to it, its brief (`you said: ...`). It is read once from the start and held apart (`brief`) while the window begins
 * further down, so it stands at the top of a long task as it does of a short one; once the window reaches the start it is the window's own first line.
 *
 * Pure: no screen, no store, no clock.
 */
import type { ReadResult } from "./source";

/** What the host's line says when it is what was said to a sub-agent. */
export const SAID = "you said: ";

/** The lines a screen draws. */
export interface TaskShown {
  /** The key number of the first line held. */
  readonly top: number;
  /** The lines held, oldest first. */
  readonly lines: readonly string[];
  /** Lines lie above the first. */
  readonly hasEarlier: boolean;
}

/** A place where pages joined: the lines from `at` on are numbered `before` or more by the host. */
export interface Cut {
  readonly at: number;
  readonly before: number;
}

export interface TaskWindow extends TaskShown {
  /** The host's `after` that reads what follows the last line held. */
  readonly cursor: number;
  /** Where pages joined, ascending; the first is at 0 and is the `before` that reads the page above. */
  readonly cuts: readonly Cut[];
}

/** Where a read was asked: the newest page, the page above a line, the lines after one. */
export type TaskPlace = { readonly last: true } | { readonly before: number } | { readonly after: number };

/** The number of the last line held, in the count the rows are keyed by. */
export const endOf = (win: TaskShown): number => win.top + win.lines.length - 1;

/** The `before` that reads the page above the lines held. */
export const aboveOf = (win: TaskWindow): number => win.cuts[0]?.before ?? 1;

/** A cut is made at the start of a page after the last one only when this many lines have come since the last cut: a task that is read every few seconds does not collect thousands. */
const CUT_EVERY = 20;

/** The window of a page read from the session's end. */
function fromEnd(got: ReadResult): TaskWindow | undefined {
  if (got.lines.length === 0) return undefined;
  const first = got.first ?? 1;
  return { top: first, lines: got.lines, hasEarlier: got.earlier === true, cursor: got.cursor, cuts: [{ at: 0, before: first }] };
}

/** The lines after the cursor go on the end. */
function afterCursor(win: TaskWindow, got: ReadResult, after: number): TaskWindow {
  // a read for another place than the window stands at (it moved while the read was out) joins nothing
  if (after !== win.cursor) return win;
  const cursor = Math.max(got.cursor, win.cursor);
  if (got.lines.length === 0) return cursor === win.cursor ? win : { ...win, cursor };
  const last = win.cuts.at(-1);
  const cuts = last === undefined || win.lines.length - last.at >= CUT_EVERY ? [...win.cuts, { at: win.lines.length, before: after + 1 }] : win.cuts;
  return { ...win, lines: [...win.lines, ...got.lines], cursor, cuts };
}

/** The lines before the first cut go on the front, and the keys of the lines held do not change. */
function beforeTop(win: TaskWindow, got: ReadResult, before: number): TaskWindow {
  if (before !== aboveOf(win)) return win;
  const first = got.first ?? before;
  // no line came but the host looked further up (it spends no more than a share of a read on lines that say nothing) and says lines lie above: the next page is asked from there
  if (got.lines.length === 0 && first < before && got.earlier === true) return { ...win, cuts: [{ at: 0, before: first }, ...win.cuts.slice(1)] };
  // nothing came, or it came no further up: nothing lies above
  if (got.lines.length === 0 || first >= before) return win.hasEarlier ? { ...win, hasEarlier: false } : win;
  const added = got.lines.length;
  return {
    top: win.top - added,
    lines: [...got.lines, ...win.lines],
    hasEarlier: got.earlier === true,
    cursor: win.cursor,
    cuts: [{ at: 0, before: first }, ...win.cuts.map((cut) => ({ at: cut.at + added, before: cut.before }))],
  };
}

/**
 * The window with the page `got` (read at `place`) joined in. The same window comes back, by identity, when the page adds nothing. A `last` page starts the window, and
 * takes the place of one held (a task that moved on by more than a bound of pages while nobody read it).
 */
export function mergePage(win: TaskWindow | undefined, got: ReadResult, place: TaskPlace): TaskWindow | undefined {
  if ("last" in place) return fromEnd(got) ?? win;
  if (win === undefined) return undefined;
  return "after" in place ? afterCursor(win, got, place.after) : beforeTop(win, got, place.before);
}

/**
 * The window without its oldest lines, from a page boundary: it starts at the first cut at or after index `start`, so what lies above the lines kept is still read from
 * that cut's own `before` and nothing between is lost. With no cut at or after `start` it starts at the last cut. A `start` of 0 or less keeps the window as it is.
 */
export function cutTo(win: TaskWindow, start: number): TaskWindow {
  if (start <= 0) return win;
  // the first cut at or after `start` keeps no more than the limits; with none, the last cut keeps the most that can be kept without losing where the page above lies
  const cut = win.cuts.find((each) => each.at >= start) ?? win.cuts.at(-1);
  if (cut === undefined || cut.at === 0) return win;
  return {
    top: win.top + cut.at,
    lines: win.lines.slice(cut.at),
    hasEarlier: true,
    cursor: win.cursor,
    cuts: win.cuts.filter((each) => each.at >= cut.at).map((each) => ({ at: each.at - cut.at, before: each.before })),
  };
}

/** The brief and the lines the rows are made of: the brief is taken out of the window when the window reaches the start, so it is one row whichever way it came. */
export function briefAndLines(
  win: TaskShown,
  brief: string | undefined,
): { readonly brief: string | undefined; readonly lines: readonly string[]; readonly top: number } {
  const first = win.lines[0];
  if (!win.hasEarlier && first !== undefined && first.startsWith(SAID)) return { brief: first, lines: win.lines.slice(1), top: win.top + 1 };
  return { brief, lines: win.lines, top: win.top };
}
