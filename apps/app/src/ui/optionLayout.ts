/**
 * Evenness, decided in one place: how a group of options (pills, chips, starters, word suggestions) sits in the room it has. A group is
 * never left ragged, two on one line and one under them; it is one of three shapes, and this picks which.
 *
 *   ( Every morning ) ( Every evening ) ( On weekdays ) ( Every week )         "row": all on one line, each its own width
 *
 *   ( Every morning  ) ( Every evening )                                     "grid": full rows of equal cells, as many on each
 *   ( On weekdays    ) ( Every week    )
 *
 *   ( Trips ) ( Money ) ( Home ) ( Plans ) ( Paper…  →                       "scroll": one line that scrolls sideways
 *
 * - All on one line when they fit there at their own widths.
 * - Otherwise full rows of equal cells: the most to a row that divides the group evenly, fits the room at the widest option's width, and
 *   needs no more than `maxRows` rows (more than that and the group is a wall, not a choice).
 * - Options whose words can wrap inside their cell (`narrowest`, each at its longest word) may then take full rows of equal cells with
 *   some labels on two lines, before anything scrolls: "Something else" is a hair too wide for half a phone's column on one line, and
 *   eight starters as two to a row, one of them on two lines, beat eight stacked or a line that hides six.
 * - Otherwise, while two still fit side by side, one line that scrolls (five or seven options have no even rows).
 * - When not even two fit side by side (the largest text sizes, the narrowest windows), one to a row: a column is even too, and nothing
 *   scrolls sideways at sizes where a sideways scroll is hardest to see.
 * - `overflow: "stack"`, for a group that must stay in view (keys you press while you type), never scrolls: where it would, it is one to a
 *   row. A sideways line shows no scroll bar, so a key past its edge would be a key you don't know is there.
 *
 * Pure, so every count and width is tested without a screen; ui/EvenOptions.tsx draws what it says.
 */

export type OptionLayout =
  /** All on one line, each at its own width. */
  | { readonly kind: "row" }
  /** Full rows of `columns` equal cells; the last row is as full as the first. */
  | { readonly kind: "grid"; readonly columns: number }
  /** One line that scrolls sideways. */
  | { readonly kind: "scroll" };

/** The most rows a grid takes before the group scrolls instead. */
export const MAX_ROWS = 4;

/** The average advance of a letter, as a share of the font size, for the app's text faces at their option weights. */
const AVERAGE_ADVANCE = 0.56;

/**
 * How a group sits: `widths` is each option's own width (labelWidth, or measured), `room` the width the group has, `gap` the space
 * between two options, across and down.
 */
export function optionLayout({
  widths,
  room,
  gap,
  narrowest,
  maxRows = MAX_ROWS,
  overflow = "scroll",
}: {
  readonly widths: readonly number[];
  /** Each option's narrowest width with its words wrapped (narrowestWidth), for options that can wrap inside a cell; absent, none wrap. */
  readonly narrowest?: readonly number[];
  readonly room: number;
  readonly gap: number;
  readonly maxRows?: number;
  /** Where no line or even rows fit: one line that scrolls, or one to a row. */
  readonly overflow?: "scroll" | "stack";
}): OptionLayout {
  const count = widths.length;
  if (count <= 1) return { kind: "row" };
  // not measured yet: one line never wraps, so nothing jumps from ragged to even
  if (!(room > 0)) return overflow === "stack" ? { kind: "grid", columns: 1 } : { kind: "scroll" };
  const line = widths.reduce((sum, width) => sum + width, 0) + gap * (count - 1);
  if (line <= room) return { kind: "row" };
  const widest = Math.max(...widths);
  const fits = (columns: number, cell = widest) => columns * cell + (columns - 1) * gap <= room;
  const grid = (cell: number): OptionLayout | null => {
    for (let columns = count - 1; columns >= 2; columns -= 1) {
      if (count % columns === 0 && count / columns <= maxRows && fits(columns, cell)) return { kind: "grid", columns };
    }
    return null;
  };
  const even = grid(widest) ?? (narrowest && narrowest.length === count ? grid(Math.min(widest, Math.max(...narrowest))) : null);
  if (even) return even;
  return overflow === "scroll" && fits(2) ? { kind: "scroll" } : { kind: "grid", columns: 1 };
}

/** The rows a grid of `columns` makes of `items`, in order. */
export function gridRows<T>(items: readonly T[], columns: number): T[][] {
  const per = Math.max(1, Math.floor(columns));
  const rows: T[][] = [];
  for (let at = 0; at < items.length; at += per) rows.push(items.slice(at, at + per));
  return rows;
}

/** An option's narrowest width: its label wrapped at every space, so as wide as its longest word, plus its chrome (as labelWidth). */
export function narrowestWidth(label: string, options: { readonly size: number; readonly scale?: number; readonly chrome: number }): number {
  let longest = "";
  for (const word of label.split(/\s+/)) if (Array.from(word).length > Array.from(longest).length) longest = word;
  return labelWidth(longest, options);
}

/**
 * An option's own width from its label, near enough to choose a shape by: the label at `size` pt grown by the text size (`scale`), plus
 * `chrome`, what the option draws around its words (padding, a clay, a check). A wrong guess only changes the shape, never evenness.
 */
export function labelWidth(label: string, { size, scale = 1, chrome }: { readonly size: number; readonly scale?: number; readonly chrome: number }): number {
  return Math.ceil([...label].length * size * AVERAGE_ADVANCE * Math.max(1, scale) + chrome);
}

/** Whether options take one row of equal cells across `room`: the widest fits its equal share of the line, gaps between. */
export function fitsEqualRow(widths: readonly number[], room: number, gap: number): boolean {
  if (widths.length === 0 || !(room > 0)) return false;
  return Math.max(...widths) <= (room - gap * (widths.length - 1)) / widths.length;
}
