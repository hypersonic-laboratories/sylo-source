// The Feed's card writer: the reader may give a post a card of numbers, and code turns what it gave into the block, never the model. The model
// writes rows of plain strings (`FeedCardAsk`), not the grammar: the block is built here from those strings alone, so nothing it says can be a
// component, an action or an address, and the strict reading in `@sylo/protocol/client/ui` checks the result as a client will. A card is kept
// only when every number in it is a number the page it names says; one that fails costs the card alone and the post stands without it.
//
// - Shapes: `stats` (1 to 4 rows of label, value, change?), `table` (a header row and rows below it), `bar` and `line` (rows of label and value).
// - Grounding: each figure in the card, its caption included, is read as a number (`1,234.5` and `1.234,5` as 1234.5) and must be one the page's
//   text holds, in the same sign. A figure like `1,234` that could be a thousand or a decimal must match the page's own spelling. Words, labels and
//   units are not held to it; the figures are what a made-up card gets wrong. It is a membership test, not proof: a small number can ground by
//   chance, so a card must hold a figure of two digits or a decimal, and the post's own words stand whatever the card says.
//
// Pure: no IO, no clock, no log.

import { FEED_CARD_TITLE_MAX, FEED_CARD_UI_MAX } from "@sylo/protocol/client/feed";
import { UI_LIMITS, validateUiBlock } from "@sylo/protocol/client/ui";
import * as z from "zod";

/** What the reader gives for a card: its kind, a caption, the number of the page every figure was found on, and rows of strings. Content: all of it. */
export const cardAskSchema = z.object({
  kind: z.enum(["stats", "table", "bar", "line"]),
  title: z.string(),
  page: z.number(),
  rows: z.array(z.array(z.union([z.string(), z.number()]))),
});
export type CardAsk = z.infer<typeof cardAskSchema>;

const FIGURE_MAX = UI_LIMITS.title;

export type CardReason = "shape" | "words" | "figures" | "ungrounded" | "size" | "unreadable";

export interface BuiltCard {
  readonly title: string;
  readonly ui: string;
}
export type CardResult = { readonly ok: true; readonly card: BuiltCard } | { readonly ok: false; readonly reason: CardReason };

/** Plain text from the model's words: the caller's pass (links, marks and invisible characters out), squeezed and cut to `max` code points. */
export type PlainWords = (text: string, max: number) => string;

const quoted = (text: string): string => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;
const list = (items: readonly string[]): string => `[${items.join(", ")}]`;

// A figure as digits and separators, with the sign in front of it when the sign stands alone (not a hyphen inside "2023-24" or a word).
const FIGURE = /(?<sign>(?<![\p{L}\p{N}])[-\u2212+])?(?<digits>\d+(?:[.,\u202f\u00a0']\d+)*)/gu;
const THOUSANDS = /^\d{1,3}(?:[.,\u202f\u00a0']\d{3})+$/u;
// One mark and three digits after it: a thousand (`1,234`) or a decimal (`1.234`), which only the page's own spelling says.
const AMBIGUOUS = /^\d{1,3}[.,]\d{3}$/u;
// A digit of another script (Arabic-Indic, Devanagari, fullwidth): the figure check reads ASCII digits only, so one of these would pass it unread.
const OTHER_DIGIT = /(?![0-9])\p{Nd}/u;

/** A figure written for reading as one number: thousands marks out, a decimal comma a point. `1,234.5`, `1.234,5` and `1234.5` are all `1234.5`. */
export function figureOf(token: string): string {
  if (AMBIGUOUS.test(token)) {
    return `?${token}`;
  }
  if (THOUSANDS.test(token)) {
    return token.replace(/[.,\u202f\u00a0']/gu, "");
  }
  // Otherwise the last mark is the decimal point and any before it a thousands mark (`1,234.5`, `1.234,5`, `4,25`).
  const mark = Math.max(token.lastIndexOf("."), token.lastIndexOf(","));
  return mark < 0 ? token : `${token.slice(0, mark).replace(/[.,\u202f\u00a0']/gu, "")}.${token.slice(mark + 1)}`;
}

/** Every figure a text holds, as `figureOf` reads them, each with its sign (`-` for a minus sign too) when it has one. */
export function figuresIn(text: string): Set<string> {
  const figures = new Set<string>();
  for (const found of text.matchAll(FIGURE)) {
    const mark = found.groups?.sign;
    // A minus sign (U+2212) and a hyphen are one sign.
    const sign = mark === undefined || mark === "+" ? (mark ?? "") : "-";
    const figure = figureOf(found.groups?.digits ?? "");
    // The page's figure stands unsigned too: a card that writes it without the sign says less than the page, and the sign is the card's to earn.
    figures.add(figure);
    figures.add(`${sign}${figure}`);
  }
  return figures;
}

/** Whether a figure is big enough not to ground by chance: two digits or a decimal. */
function substantial(figure: string): boolean {
  return /\d{2}|\./u.test(figure.replace(/^[-+?]/u, ""));
}

// A cell as plain words: none when nothing is left of it, when it is longer than a cell holds (cut, a figure might be cut with it) or when it
// holds a digit the figure check can't read.
function cellOf(cell: string | number, plain: PlainWords): string | undefined {
  const text = plain(String(cell), 10 * FIGURE_MAX);
  return text === "" || [...text].length > FIGURE_MAX || OTHER_DIGIT.test(text) ? undefined : text;
}

function rowsOf(ask: CardAsk, plain: PlainWords): string[][] | undefined {
  const rows = ask.rows.map((row) => row.map((cell) => cellOf(cell, plain)));
  return rows.every((row) => row.every((cell) => cell !== undefined)) ? (rows as string[][]) : undefined;
}

// A chart's value as a grammar number: a cell of exactly one figure (a value with its context, "3.9 to 12" or "12 (Q3)", is not one number), as plain
// digits, at most 15 before the point and 6 after, with its sign. Undefined for anything else.
function numberOf(cell: string): string | undefined {
  const found = [...cell.matchAll(FIGURE)];
  const only = found.length === 1 ? found[0] : undefined;
  const digits = only?.groups?.digits ?? "";
  // A chart's `1,234` is a thousand and its `1.234` a decimal, the English way; the page must spell it the same (the figure check).
  const read = AMBIGUOUS.test(digits) ? digits.replace(",", "") : figureOf(digits);
  if (!/^\d{1,15}(?:\.\d{1,6})?$/u.test(read) || /^0\d/u.test(read)) {
    return undefined;
  }
  return only?.groups?.sign !== undefined && only.groups.sign !== "+" && Number(read) !== 0 ? `-${read}` : read;
}

function block(ask: CardAsk, rows: readonly string[][]): { readonly line: string; readonly words: readonly string[] } | CardReason {
  switch (ask.kind) {
    case "stats": {
      if (rows.length < 1 || rows.length > UI_LIMITS.stats || rows.some((row) => row.length < 2 || row.length > 3)) {
        return "shape";
      }
      const stats = rows.map((row) => `Stat(${row.map(quoted).join(", ")})`);
      return { line: `c = Stats(${list(stats)})`, words: rows.flat() };
    }
    case "table": {
      const width = rows[0]?.length ?? 0;
      if (rows.length < 2 || rows.length > UI_LIMITS.tableRows + 1 || width < 1 || width > UI_LIMITS.tableColumns || rows.some((row) => row.length !== width)) {
        return "shape";
      }
      return { line: `c = Table(${list(rows.map((row) => list(row.map(quoted))))})`, words: rows.flat() };
    }
    default: {
      if (rows.length < 2 || rows.length > UI_LIMITS.chartPoints || rows.some((row) => row.length !== 2)) {
        return "shape";
      }
      const values = rows.map((row) => numberOf(row[1] ?? ""));
      if (values.some((value) => value === undefined)) {
        return "figures";
      }
      const line = `c = Chart(${quoted(ask.kind)}, ${list(rows.map((row) => quoted(row[0] ?? "")))}, ${list(values as string[])})`;
      return { line, words: rows.flat() };
    }
  }
}

/**
 * A card from what the reader gave, or why it can't be one. `pageText` is the text of the page the card names, the one the reader was shown.
 * The block it builds has its figures from the reader's strings and nothing else; it is read back with the strict reading, held to one of the
 * four parts a card may hold, to the statements and size a card is held to, and every figure in it must be on the page.
 */
export function buildCard(ask: unknown, pageText: string, plain: PlainWords): CardResult {
  const parsed = cardAskSchema.safeParse(ask);
  if (!parsed.success) {
    return { ok: false, reason: "shape" };
  }
  const asked = parsed.data;
  const title = plain(asked.title, FEED_CARD_TITLE_MAX);
  const rows = rowsOf(asked, plain);
  if (title === "" || rows === undefined) {
    return { ok: false, reason: "words" };
  }
  const built = block(asked, rows);
  if (typeof built === "string") {
    return { ok: false, reason: built };
  }
  const known = figuresIn(pageText);
  const claimed = [title, ...built.words].flatMap((word) => [...figuresIn(word)]);
  if (OTHER_DIGIT.test(title) || !claimed.some(substantial) || claimed.some((figure) => !known.has(figure))) {
    return { ok: false, reason: "ungrounded" };
  }
  const ui = ["root = Stack([c])", built.line].join("\n");
  if ([...ui].length > FEED_CARD_UI_MAX) {
    return { ok: false, reason: "size" };
  }
  const reading = validateUiBlock(ui);
  const part = reading.kind === "ui" && reading.root.children.length === 1 ? reading.root.children[0]?.type : undefined;
  if (part !== "Stats" && part !== "Table" && part !== "Chart") {
    return { ok: false, reason: "unreadable" };
  }
  return { ok: true, card: { title, ui } };
}
