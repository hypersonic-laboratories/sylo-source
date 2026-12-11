/**
 * Rows read from further back are measured before the list shows them. A page of older messages lands above the first row; drawn into the
 * list at a guessed height, each row moved everything under it when it was measured, a beat later, as you scrolled up to it. Instead the
 * page is held back for the frames it takes to lay it out off screen (Transcript's measuring layer), and goes into the list with every
 * row's height already known (`knownRowSize`, Legend List's `getFixedItemSize`), so nothing under it moves when it is drawn.
 *
 * A row draws differently as the chat's first (no row above it: the time over it) than under another, so the first row has a key of its
 * own (`rowKey`): when a page lands above it, the list takes it as a new row whose height, under its new neighbour, was measured with the
 * page, instead of finding out later, as you reach it, that it changed. The pure choice is `heldCount`, tested apart.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** How long a page waits for its rows to be measured before it goes into the list as it is: a row that never lays out never holds it up. */
export const HOLD_MAX_MS = 2000;
/**
 * The list always draws its first rows (Legend List's `alwaysRender`): the read starts a few rows before the top is reached, and a row
 * the list had not drawn when a page landed above it was measured only as you reached it, moving what you were reading.
 */
export const DRAWN_AT_TOP = { top: 8 } as const;

type Row = { readonly id: string };

const FIRST = "\u0000first";

/** The list's key for a row: the first row's differs, for it draws differently once a row is above it. */
export function rowKey(row: Row, index: number): string {
  return index === 0 ? row.id + FIRST : row.id;
}

/** The heights rows were measured at, by `rowKey`, at the width they were measured for. */
const sizes = new Map<string, number>();
let sizesWidth = 0;

/** The measured height of a row (Legend List's `getFixedItemSize`): undefined for a row not measured ahead, which the list measures itself. */
export function knownRowSize(row: Row, index: number): number | undefined {
  return sizes.get(rowKey(row, index));
}

/** A row laid out off screen at this height and width; another width (a window resized) starts over. */
export function noteRowSize(key: string, height: number, width: number): void {
  if (Math.abs(width - sizesWidth) > 0.5) {
    sizes.clear();
    sizesWidth = width;
  }
  if (height > 0) sizes.set(key, height);
}

/** Forgets every measured row (the tests start clean). */
export function forgetRowSizes(): void {
  sizes.clear();
  sizesWidth = 0;
}

/**
 * How many rows at the front of `rows` are held back: those added above the row that was shown first, while any of them, or that row
 * under its new neighbour, is unmeasured. None when nothing was shown yet, when that row is gone (another chat, a window around an old
 * message), or once all are measured. `measured` is asked by `rowKey`.
 */
export function heldCount(rows: readonly Row[], shownFirst: string | undefined, measured: (key: string) => boolean): number {
  const at = shownFirst === undefined ? -1 : rows.findIndex((row) => row.id === shownFirst);
  if (at <= 0) return 0;
  for (let i = 0; i <= at; i += 1) if (!measured(rowKey(rows[i] as Row, i))) return at;
  return 0;
}

/**
 * The chat's rows split into those the list shows and those held back above them while they are measured. `measure` is what the
 * measuring layer lays out, each with the row above it: the held rows and, under them, the row that was first.
 */
export function useHeldRows<T extends Row>(
  rows: T[],
  thread: string | null,
): {
  shown: T[];
  held: number;
  measure: readonly { row: T; prev: T | undefined; index: number }[];
  onMeasured: (index: number, height: number, width: number) => void;
} {
  const [, redraw] = useState(0);
  const shownFirst = useRef<{ thread: string | null; id: string | undefined }>({ thread, id: undefined });
  // the first row of a held page and when it was first held: past HOLD_MAX_MS it goes in as it is
  const since = useRef<{ id: string; at: number } | null>(null);
  if (shownFirst.current.thread !== thread) shownFirst.current = { thread, id: undefined };
  let count = heldCount(rows, shownFirst.current.id, (key) => sizes.has(key));
  const head = count > 0 ? (rows[0] as T).id : undefined;
  if (head === undefined) since.current = null;
  else if (since.current?.id !== head) since.current = { id: head, at: Date.now() };
  else if (Date.now() - since.current.at >= HOLD_MAX_MS) count = 0;
  if (count === 0) shownFirst.current = { thread, id: rows[0]?.id };
  // the fallback's own redraw: nothing else may come along to let the page in
  useEffect(() => {
    if (head === undefined) return;
    const timer = setTimeout(() => redraw((n) => n + 1), HOLD_MAX_MS + 20);
    return () => clearTimeout(timer);
  }, [head]);
  const measure = useMemo(() => (count > 0 ? rows.slice(0, count + 1).map((row, index) => ({ row, prev: rows[index - 1], index })) : []), [rows, count]);
  const shown = useMemo(() => (count > 0 ? rows.slice(count) : rows), [rows, count]);
  // one function for as long as the rows being measured are the same: a parent that draws again hands the list nothing new
  const onMeasured = useCallback(
    (at: number, height: number, width: number) => {
      const one = measure[at];
      if (one === undefined) return;
      noteRowSize(rowKey(one.row, one.index), height, width);
      // the last of them measured: the page goes into the list
      if (measure.every((each) => sizes.has(rowKey(each.row, each.index)))) redraw((n) => n + 1);
    },
    [measure],
  );
  return { shown, held: count, measure, onMeasured };
}
