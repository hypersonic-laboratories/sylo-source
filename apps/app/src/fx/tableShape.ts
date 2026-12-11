import type { Span } from "./markdown";

const COL_MIN = 76;
const COL_MAX = 220;
export const cellPad = (cols: number) => (cols >= 4 ? 20 : 24); // the cell's own horizontal padding, both sides
// A word's width is never under-counted: a column sized to it must hold it, since a cell never breaks inside a word.
const LETTER_W = 9.2;
const WIDE_W = 10.6;
const DIGIT_W = 9.8;
const NARROW_W = 4.5; // . , : ; ' | ! i l j t f I
const CHAR_W = 8; // pt: one character of the cell's text, measured by eye (no layout engine here)

const textLen = (cell: Span[] | undefined) => (cell ?? []).reduce((m, s) => m + s.text.length, 0);
/** The width of a word in the 15 pt cell text: capitals, digits and the wide letters run wider than the rest. */
const wordPt = (w: string) =>
  [...w].reduce((n, ch) => n + (/[0-9]/.test(ch) ? DIGIT_W : /[A-HJ-Zmw@%&]/.test(ch) ? WIDE_W : /[.,:;'|!iljtfI]/.test(ch) ? NARROW_W : LETTER_W), 0);
/** The width of a text drawn on one unbroken line, in pt: what a cell that must not wrap needs. */
export const linePt = (text: string) => wordPt(text.trim());
const wordWidth = (cell: Span[] | undefined) =>
  (cell ?? [])
    .map((s) => s.text)
    .join("")
    .split(/\s+/)
    .reduce((m, w) => Math.max(m, wordPt(w)), 0);

export type TableShape = {
  /** Width each column needs to scroll in at its natural size. */
  natural: number[];
  /** Narrowest each column may get when the table shares the bubble's width: its longest word, padded. */
  min: number[];
  /** Share of the spare width each column takes: its content, between a floor and a ceiling. */
  weight: number[];
};

/** What a table's columns want, from its text alone. Pure: the tests pin it. */
export function tableShape(head: Span[][], rows: Span[][][]): TableShape {
  const cols = head.length;
  const natural: number[] = [];
  const min: number[] = [];
  const weight: number[] = [];
  for (let c = 0; c < cols; c++) {
    const cells = [head[c], ...rows.map((r) => r[c])];
    const longest = cells.reduce((n, cell) => Math.max(n, textLen(cell)), 0);
    const mean = cells.reduce((n, cell) => n + textLen(cell), 0) / cells.length;
    const word = cells.reduce((n, cell) => Math.max(n, wordWidth(cell)), 0);
    natural.push(Math.max(COL_MIN, Math.min(COL_MAX, longest * CHAR_W + 28)));
    min.push(Math.max(48, Math.min(COL_MAX, Math.ceil(word) + cellPad(cols))));
    weight.push(Math.max(8, Math.min(48, (longest + mean) / 2)));
  }
  return { natural, min, weight };
}

/** Whether a table fits in `width` with every column at its narrowest. */
export function tableFits(shape: TableShape, width: number) {
  return shape.min.reduce((a, b) => a + b, 0) <= width;
}

/** How far a sideways table has scrolled, and how wide its content is. */
export type TableReach = { x: number; content: number };

/**
 * A scroll event of a sideways table, as the table's reach. The offset is read now, never inside the state updater: React may run the
 * updater after the event has been released (its `nativeEvent` is then null), and on a phone that crashed the whole chat on a swipe.
 */
export function reachAfterScroll(e: { nativeEvent: { contentOffset: { x: number } } }): (was: TableReach) => TableReach {
  const x = e.nativeEvent.contentOffset.x;
  return (was) => (was.x === x ? was : { ...was, x });
}

/** Where a table's columns are when the finger has moved `dx` since it went down with the columns at `start`: never past either end. */
export function tableFollow(start: number, farthest: number, dx: number): number {
  "worklet";
  return Math.max(0, Math.min(farthest, start - dx));
}

/**
 * Where a strip of cards (`step` apart, `farthest` the most it can scroll) settles when the finger lifts: the nearest card, and a flick (`velocity` of the columns, pt/s,
 * more than `SNAP_FLICK`) moves it on one card from the one it started at, never two.
 */
export const SNAP_FLICK = 400;
export function snapTarget(startAt: number, offset: number, velocity: number, step: number, farthest: number): number {
  "worklet";
  if (step <= 0) return Math.max(0, Math.min(farthest, offset));
  const from = Math.round(startAt / step);
  let card = Math.round(offset / step);
  if (Math.abs(velocity) > SNAP_FLICK) card = velocity > 0 ? Math.max(card, from + 1) : Math.min(card, from - 1);
  card = Math.max(from - 1, Math.min(from + 1, card));
  return Math.max(0, Math.min(farthest, card * step));
}

/** Whether a row's cells `from` up to `to` hold the same text and marks: a table parsed again as it streams brings equal rows as new arrays. */
export function sameCells(a: Span[][], b: Span[][], from: number, to: number): boolean {
  if (a === b) return true;
  for (let c = from; c < to; c++) {
    const x = a[c] ?? [];
    const y = b[c] ?? [];
    if (x.length !== y.length) return false;
    for (const [i, s] of x.entries()) {
      const o = y[i] as Span;
      if (s.text !== o.text || s.bold !== o.bold || s.italic !== o.italic || s.code !== o.code || s.href !== o.href) return false;
    }
  }
  return true;
}
