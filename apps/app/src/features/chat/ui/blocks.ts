/**
 * The app's side of a `sylo-ui` block (client protocol, rules 265 to 276): every decision the renderer makes that can be made without a
 * screen, so each one is tested. The format itself (its grammar, its catalogue, its strict reading and its plain text) is
 * `@sylo/protocol/client/ui`; this module only decides how a message that holds a block is laid out, when a block still being written is read
 * again, what each tap does, and how each component is said to a screen reader.
 *
 *   messageParts(text, streaming)       a reply's words and its block, in order: words and block sit in Sylo's one bubble
 *   readBlock(body, open)               the block as the renderer draws it (the protocol's strict reading; a block still open reads its
 *                                       finished lines only)
 *   readAgainIn(lastReadAt, now)        how long a block still being written waits before it is read again (at most once every 80 ms)
 *   pendingShapes(body)                 for each child of the root, the component its statement is starting to write: its skeleton's shape
 *   tapFor(action, device)              what a tap does: send the words shown, fill the composer, open a page or a thing, or ask before a link
 *   mapsUrl(name, address, platform)    the place's search in Apple or Google Maps, opened only through the same ask
 *   urlParts(url)                       a link as the ask shows it: the host apart, so it reads in bold
 *   blockSpans(text, compact)           a block's words with the web addresses in them as links (the chat's own detection), each shown at most `compact` long
 *   tableLayout(header, rows, room)     whether a table shares the width or scrolls with its first column held
 *   tableRowLabels / chartLabel / …     how each component is read aloud
 *   chartGeometry(kind, values, w, h)   a bar or line chart's marks, from its numbers alone
 *   chartLabelWidths(kind, n, w, inset) the widths of the labels under them, so each sits under its mark
 *
 * Nothing here runs anything a block says. A block is data: a tap's outcome is chosen from four fixed kinds, a link is checked again (https,
 * a domain name, no credentials) however the block was read, and words a tap sends are the words the person sees on it.
 */
import { plural, t } from "@lingui/core/macro";
import { findUiBlocks, freeUiTables, spotLetter, type UiAction, type UiNode, type UiReading, uiUrlHost, validateUiBlock } from "@sylo/protocol/client/ui";

import { linkSpans, type Span } from "../../../fx/markdown";
import { cellPad, linePt, tableFits, tableShape } from "../../../fx/tableShape";

// --- A message that holds a block ------------------------------------------------------------------------------------------------------

/** A reply in its parts: words (Markdown) and blocks, all drawn inside the message's one bubble. */
export type MessagePart = { readonly kind: "text"; readonly text: string } | { readonly kind: "ui"; readonly body: string; readonly open: boolean };

// The start of a fence that may yet become ```sylo-ui: a line of backticks whose words so far are a beginning of `sylo-ui`.
const FENCE_START = /(^|\n)[ \t]*`{3,}([\w-]*)[ \t]*$/;

// The start of a block written between tags (`<sylo ui show>` to `</sylo>`, the protocol's alias): a last line that is a beginning of such an opening tag, or the whole tag.
const TAG_WORDS = /^<sylo(?:[\s_-]+[a-z]*){0,2}>?$/;

function startsTag(line: string): boolean {
  const word = line.trim().toLowerCase();
  return word !== "" && ("<sylo".startsWith(word) || TAG_WORDS.test(word));
}

/**
 * While a reply streams, a last line that may still become a block's opening fence ("```", "```syl") is held back until it is whole: shown
 * as it is, it would be a code box for a frame, then a block. Nothing else is held back.
 */
export function withoutFenceStart(text: string): string {
  const lineStart = text.lastIndexOf("\n") + 1;
  if (startsTag(text.slice(lineStart))) return text.slice(0, lineStart);
  const match = FENCE_START.exec(text);
  if (!match) return text;
  const info = match[2] ?? "";
  if (!"sylo-ui".startsWith(info)) return text;
  const before = text.slice(0, match.index + (match[1] ?? "").length);
  // a fence that closes one already open (an odd count of fence lines before it) is no start: it ends its block
  const fences = before.split("\n").filter((line) => /^\s*(`{3,}|~{3,})/.test(line)).length;
  return fences % 2 === 1 ? text : before;
}

/**
 * A reply's words as they are drawn: a table the model fenced under our own name (a code box labelled `sylo` of pipes, owner-asks-9) is the table it is, so
 * no reply shows a fence of ours as code. While it streams a last line that may still open a block's fence is held back first, as `withoutFenceStart` does.
 */
export function readableWords(text: string, streaming: boolean): string {
  return freeUiTables(streaming ? withoutFenceStart(text) : text, !streaming);
}

/**
 * The words of a reply as it streams, before its first block: the live words run ahead of the message the layout reads, so a block's opening and its first
 * statements can be in them a frame before the message holds a block, and shown as they are they would be a bubble of `root = Stack(...)`. They stop where the
 * block starts (it is drawn once the message holds it), and a last line that may still open one is held back, as `withoutFenceStart` does.
 */
export function wordsBeforeBlock(text: string): string {
  const source = readableWords(text, true);
  const first = findUiBlocks(source)[0];
  return first === undefined ? source : source.slice(0, first.start);
}

/** A reply's parts in order. Words around a block keep their own Markdown; blank words between parts are dropped. */
export function messageParts(text: string, streaming = false): MessagePart[] {
  const source = readableWords(text, streaming);
  const parts: MessagePart[] = [];
  let at = 0;
  // words before a block lose the line break that leads into its fence; the reply's last words keep their end as it is, since while it
  // streams a trailing space is what says its last word is whole (StreamingText shows whole words only)
  const words = (slice: string, last: boolean) => {
    const trimmed = slice.replace(/^\s*\n/, "");
    const text = last ? trimmed : trimmed.replace(/\s+$/, "");
    if (text.trim() !== "") parts.push({ kind: "text", text });
  };
  for (const span of findUiBlocks(source)) {
    words(source.slice(at, span.start), false);
    parts.push({ kind: "ui", body: span.body, open: span.open });
    at = span.end;
  }
  words(source.slice(at), true);
  return parts;
}

/** Whether a reply holds a block (open or closed): such a message is laid out in parts, the block inside the one bubble. */
export function hasUiBlock(text: string): boolean {
  return findUiBlocks(text).length > 0;
}

// --- Reading a block --------------------------------------------------------------------------------------------------------------------

/** How often a block still being written is read again, at most (design: once a frame, throttled to 80 ms). */
export const READ_EVERY_MS = 80;

/** The block as drawn: the protocol's strict reading, never a trust in the loop's repair (rule 270). */
export function readBlock(body: string, open: boolean): UiReading {
  return validateUiBlock(body, { open });
}

/** How long to wait before reading a block that changed again: none once READ_EVERY_MS has passed since the last read. */
export function readAgainIn(lastReadAt: number, now: number): number {
  return Math.max(0, Math.min(READ_EVERY_MS, lastReadAt + READ_EVERY_MS - now));
}

/** The components a child may be: a skeleton is drawn in its shape while its statement is written. */
export type ShapeName = "Table" | "Options" | "Place" | "Flight" | "Fares" | "Stays" | "Checklist" | "Timeline" | "Stats" | "Chart" | "Link" | "Buttons";
const SHAPES = new Set<string>(["Table", "Options", "Place", "Flight", "Fares", "Stays", "Checklist", "Timeline", "Stats", "Chart", "Link", "Buttons"]);

const ROOT_LINE = /^root\s*=\s*Stack\(\s*\[([^\]]*)\]/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * For each child the root names, in order, the component its statement calls so far (even half-written), or undefined when its statement
 * hasn't started or the root names it some other way. Only for skeletons: what is drawn always comes from `readBlock`.
 */
export function pendingShapes(body: string): (ShapeName | undefined)[] {
  const lines = body.split("\n").map((line) => line.trim());
  const rootLine = lines.findLast((line) => ROOT_LINE.test(line));
  const names = rootLine ? (ROOT_LINE.exec(rootLine)?.[1] ?? "").split(",").map((name) => name.trim()) : [];
  if (!names.every((name) => NAME.test(name))) return [];
  return names.map((name) => {
    const line = lines.findLast((each) => each.startsWith(`${name} =`) || each.startsWith(`${name}=`));
    const called = line ? /=\s*([A-Z][A-Za-z]*)/.exec(line)?.[1] : undefined;
    return called && SHAPES.has(called) ? (called as ShapeName) : undefined;
  });
}

/** A child's skeleton shape: what its statement calls, when the root's children line up with its names; else none. */
export function shapeOf(shapes: readonly (ShapeName | undefined)[], children: readonly UiNode[], index: number): ShapeName | undefined {
  return shapes.length === children.length ? shapes[index] : undefined;
}

/**
 * The place of a child of a Stack that stands as one of the root's children, which its choices and checklist are keyed by (a row of choices
 * spent, a list's ticks). The root's children are 0, 1, 2… (at most `UI_LIMITS.statements`, under 100); the children of the one at `parent`
 * are `(parent + 1) × 100` on, so none takes the place of the root's: under the first, `parent × 100 + at + 1` gave the second's place, and
 * a tap on one row of choices marked the other's as chosen too.
 */
export function nestedIndex(parent: number, at: number): number {
  return (parent + 1) * 100 + at;
}

// --- Taps -------------------------------------------------------------------------------------------------------------------------------

/**
 * What a tap does, of four kinds and nothing else (rule 269): `send` the words the person sees, as their own message; `draft` words into the
 * composer, unsent; `navigate` to a page or a thing on this device; `confirm` a web page before it opens. `unavailable`: what it names isn't
 * on this device, or its link fails the check, so it is drawn disabled.
 */
/** A block's choice by its place: the child's index in the root and the choice's index in it. A pick's card has the same id, so a tap on the card finds its choice. */
export const choiceKey = (index: number, item: number): string => `${index}:${item}`;

export type Tap =
  | { readonly kind: "send"; readonly text: string }
  | { readonly kind: "draft"; readonly text: string }
  | { readonly kind: "navigate"; readonly href: `/mepedia/${string}` | `/things/${string}` }
  | { readonly kind: "confirm"; readonly url: string; readonly host: string }
  | { readonly kind: "unavailable" };

/** What this device holds that `@Open` may name: a page's route by its address (`person/ana-souza`), and whether a thing is here. */
export type DeviceTargets = {
  readonly pageId: (address: string) => string | undefined;
  readonly hasThing: (id: string) => boolean;
};

const NONE: DeviceTargets = { pageId: () => undefined, hasThing: () => false };

export function tapFor(action: UiAction, device: DeviceTargets = NONE): Tap {
  switch (action.kind) {
    case "reply":
      return action.text.trim() === "" ? { kind: "unavailable" } : { kind: "send", text: action.text };
    case "draft":
      return action.text.trim() === "" ? { kind: "unavailable" } : { kind: "draft", text: action.text };
    case "open": {
      if (action.target === "thing") return device.hasThing(action.id) ? { kind: "navigate", href: `/things/${action.id}` } : { kind: "unavailable" };
      const id = device.pageId(action.id);
      return id === undefined ? { kind: "unavailable" } : { kind: "navigate", href: `/mepedia/${id}` };
    }
    case "open_url": {
      // checked again, whatever the reading said: https, a domain name, no credentials or port
      const host = uiUrlHost(action.url);
      return host === undefined ? { kind: "unavailable" } : { kind: "confirm", url: action.url, host };
    }
  }
}

/** Whether a tap spends its block: a block sends once (rule 273), so after one send its other choices fade. */
export function spends(tap: Tap): boolean {
  return tap.kind === "send";
}

/** The words a screen reader adds to a control, after its own label: where the tap goes, when it isn't a message. */
export function tapHint(tap: Tap): string | undefined {
  switch (tap.kind) {
    case "send":
      return t`Sends this as your message`;
    case "draft":
      return t`Puts these words in your message, unsent`;
    case "navigate":
      return tap.href.startsWith("/things/") ? t`Opens it in Tasks` : t`Opens its page in Mepedia`;
    case "confirm":
      return t`Opens ${{ host: tap.host }}, after asking`;
    case "unavailable":
      return t`Not on this device`;
  }
}

/** The page `address` names (`person/ana-souza`), among pages this device shows by kind and name: its id, or undefined. */
export function pageIdFor(
  address: string,
  pages: readonly { readonly id: string; readonly kind: string; readonly name: string }[],
  slug: (name: string) => string,
): string | undefined {
  const [kind, wanted, ...rest] = address.split("/");
  if (!kind || !wanted || rest.length > 0) return undefined;
  return pages.find((page) => page.kind === kind && slug(page.name) === wanted)?.id;
}

/** The place's search in Maps: Apple's on Apple devices, Google's elsewhere. Opened only after the person sees it (`confirm`). */
export function mapsUrl(name: string, address: string, platform: string): string {
  const query = encodeURIComponent([name, address].filter((part) => part.trim() !== "").join(", "));
  return platform === "ios" || platform === "macos" ? `https://maps.apple.com/?q=${query}` : `https://www.google.com/maps/search/?api=1&query=${query}`;
}

/** A link as the ask shows it, whole: what comes before its host, the host (drawn in bold), and the rest. */
export function urlParts(url: string): { readonly before: string; readonly host: string; readonly after: string } {
  const host = uiUrlHost(url);
  if (host === undefined) return { before: "", host: "", after: url };
  const start = "https://".length;
  return { before: url.slice(0, start), host: url.slice(start, start + host.length), after: url.slice(start + host.length) };
}

/**
 * A block's words read for links, by the same detection the chat's paragraphs and tables use (`linkSpans`). Only an address the ask can show
 * stays a link (`https`, a domain name, no credentials: `uiUrlHost`); a phone number or a mail address in a block is its words, since a tap here
 * is one of four kinds and none of them dials. A link's words stay whatever they were written as; `compact` shortens one that is its own address.
 */
export function blockSpans(text: string, compact = 0): Span[] {
  const spans: Span[] = [];
  for (const span of linkSpans(text, compact)) {
    const plain = span.href === undefined || uiUrlHost(span.href) === undefined;
    const last = spans.at(-1);
    if (plain && last !== undefined && last.href === undefined) spans[spans.length - 1] = { text: last.text + span.text, bold: false };
    else spans.push(plain ? { text: span.text, bold: false } : span);
  }
  return spans;
}

/** The words of spans, as drawn. */
export const spansText = (spans: readonly Span[]): string => spans.map((span) => span.text).join("");

// --- Layout -----------------------------------------------------------------------------------------------------------------------------

const spans = (cells: readonly string[]): Span[][] => cells.map((text) => [{ text, bold: false }]);

/** A first column whose cells are all this many characters or fewer is never broken inside a cell. */
const NAMES_MAX = 14;

/**
 * How a table sits in `room` pt: `fit`, its columns sharing the width (each at least its longest word); or `scroll`, each column at its
 * natural width, the first held in place while the rest scroll under the edge. A table of up to three columns that fits shares; one that
 * doesn't, and every wider table that doesn't fit, scrolls.
 */
export function tableLayout(
  header: readonly string[],
  rows: readonly (readonly string[])[],
  room: number,
  pad: { readonly inner: number; readonly edge: number } = { inner: 24, edge: 28 },
): { mode: "fit" | "scroll"; natural: number[]; min: number[]; weight: number[] } {
  const shape = tableShape(
    spans(header),
    rows.map((row) => spans(row)),
  );
  // each column's narrowest with this table's own cell padding (the measure counts 20 to 24 pt), and a point to spare
  const cols = header.length;
  const min = shape.min.map((m, c) => m - cellPad(cols) + (c === 0 || c === cols - 1 ? pad.edge : pad.inner) + 2);
  // the column that names each row holds each cell whole when they are all short (a time, a date, a short name): "11am-3:30pm" never splits
  const names = [header[0] ?? "", ...rows.map((row) => row[0] ?? "")];
  if (names.every((cell) => cell.length <= NAMES_MAX)) {
    const whole = names.reduce((m, cell) => Math.max(m, Math.ceil(linePt(cell))), 0);
    min[0] = Math.max(min[0] ?? 0, whole + pad.edge + 2);
  }
  const natural = shape.natural.map((n, c) => Math.max(n, min[c] ?? 0));
  const fits = room <= 0 || tableFits({ ...shape, min }, room);
  return { mode: fits ? "fit" : "scroll", natural, min, weight: shape.weight };
}

/**
 * The width of a scrolling table's first column, which stays put while the rest moves: its widest text as it is drawn (`measured`, in
 * pt, from a layout), `pad` for the cell's padding and a point to spare, so no time or name breaks in the middle; held to `share` of the
 * card (`room`) so the rest keeps room to move (its words wrap past that), but never under `least`. Before it is measured, `estimate`.
 */
export function pinnedWidth(measured: number, estimate: number, room: number, pad: number, least: number, share = 0.45): number {
  if (!(measured > 0)) return estimate;
  return Math.min(Math.ceil(measured) + pad + 1, Math.max(least, Math.floor(room * share)));
}

/** The position bar's thumb inside its `track` (pt): as wide as the share of the table the card shows (at least `floor`), as far along as `x` of `content` has scrolled. */
export function positionThumb(track: number, viewport: number, content: number, x: number, floor = 24): { width: number; start: number } {
  "worklet";
  if (!(content > 0) || !(viewport > 0) || content <= viewport) return { width: Math.max(0, track), start: 0 };
  const width = Math.min(track, Math.max(floor, track * (viewport / content)));
  const along = Math.min(1, Math.max(0, x / (content - viewport)));
  return { width, start: along * (track - width) };
}

/**
 * How a row of tiles (options, stats) fills its room, evenly: all in one row of equal cells when each gets at least `min`; else two to a
 * row when the count is even and two fit; else, where nothing even fits, `overflow`: one line that scrolls sideways (options), or one to a
 * row (stats, which must all stay in view). Never a ragged last row.
 */
export function tileColumns(count: number, room: number, min: number, gap: number, overflow: "scroll" | "stack"): number | "scroll" {
  if (count <= 0) return 1;
  const fits = (n: number) => n * min + (n - 1) * gap <= room;
  if (fits(count)) return count;
  if (count % 2 === 0 && fits(2)) return 2;
  return overflow === "scroll" && fits(2) ? "scroll" : 1;
}

/** The widest a sideways line reaches past its column: a phone's margins and the room a reply leaves on its right fit; past this the edge is a
 * desktop pane's, not the screen's, and the line keeps `bleed`. */
const MAX_BLEED = 72;

/** How far a sideways line of tiles reaches past one side of its column: to the screen's edge (`gap`, measured) when that edge is near, else `bleed`. */
export function tileBleed(gap: number | undefined, bleed: number): number {
  if (gap === undefined || !Number.isFinite(gap)) return bleed;
  return gap >= 0 && gap <= MAX_BLEED ? Math.round(gap) : bleed;
}

/** How deep the fade at a sideways line's edge runs, where it has more to show: the cue that it scrolls. */
export const SIDE_FADE = 36;

/**
 * The web's fade at a sideways line's edges, as a CSS mask: the tiles themselves thin out to nothing over `SIDE_FADE` at each edge with more beyond
 * it (`start` once it has scrolled away from its first tile, `end` while it has more to its right), so it shows the sky, a picture or the plain page
 * as it is behind them. Nothing when neither edge has more.
 */
export function tileLineMask(start: boolean, end: boolean, fade: number = SIDE_FADE): string | undefined {
  if (!start && !end) return undefined;
  const lead = start ? `rgba(0,0,0,0) 0px, rgba(0,0,0,0.55) ${Math.round(fade * 0.45)}px, #000 ${fade}px` : "#000 0px";
  const tail = end ? `#000 calc(100% - ${fade}px), rgba(0,0,0,0.55) calc(100% - ${Math.round(fade * 0.45)}px), rgba(0,0,0,0) 100%` : "#000 100%";
  return `linear-gradient(to right, ${lead}, ${tail})`;
}

/** The faintest a tile in a sideways line is drawn on a phone, when only a sliver of it shows at the edge. */
export const PEEK_DIM = 0.45;

/**
 * A phone's cue that a sideways line scrolls (it has no mask for a view): each tile is drawn as faint as it is hidden, so the one peeking in at the
 * screen's edge is dim and comes up to full as it scrolls into view. `from` and `to` are the tile's place in the line, `offset` how far it has
 * scrolled, `view` the line's width.
 */
export function tilePeekOpacity(from: number, to: number, offset: number, view: number): number {
  "worklet";
  const width = to - from;
  if (!(width > 0) || !(view > 0)) return 1;
  const shown = Math.min(1, Math.max(0, (Math.min(to, offset + view) - Math.max(from, offset)) / width));
  return PEEK_DIM + (1 - PEEK_DIM) * shown;
}

/** Each body row of a table as one line read aloud: its first cell, then every other column's header with its cell. */
export function tableRowLabels(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  return rows.map((row) => {
    const [first = "", ...rest] = row;
    const named = rest.map((cell, i) => {
      const head = header[i + 1]?.trim() ?? "";
      return head === "" ? cell : `${head}: ${cell}`;
    });
    return [first, ...named].filter((part) => part.trim() !== "").join(", ");
  });
}

/** The table itself, as a screen reader meets it: its caption, how many rows and columns, and its header. */
export function tableLabel(header: readonly string[], rows: number, caption?: string): string {
  const head = header.filter((cell) => cell.trim() !== "").join(", ");
  const columns = header.length;
  return [caption, plural(rows, { one: `Table: # row, ${columns} columns`, other: `Table: # rows, ${columns} columns` }), head].filter(Boolean).join(". ");
}

/** A chart read as the table it draws: "Bar chart, Spend this week. Mon 12, Tue 30, …". */
export function chartLabel(kind: "bar" | "line", labels: readonly string[], values: readonly number[], title?: string): string {
  const points = labels.map((label, i) => `${label} ${formatValue(values[i] ?? 0)}`).join(", ");
  const head = kind === "bar" ? (title ? t`Bar chart, ${title}` : t`Bar chart`) : title ? t`Line chart, ${title}` : t`Line chart`;
  return [head, points].join(". ");
}

/** A number as a chart prints it: whole numbers as they are, others to two places at most, no trailing zeros. */
export function formatValue(value: number): string {
  if (!Number.isFinite(value)) return "";
  const rounded = Math.round(value * 100) / 100;
  const text = Math.abs(rounded) >= 1000 ? Math.round(rounded).toLocaleString("en-US") : String(rounded);
  return text.replace("-", "−");
}

export type ChartMark = { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly value: number };

/**
 * A chart's marks inside a `width` × `height` box, from its numbers alone: bars from a zero baseline (negative bars below it), a line's
 * points at each value. A bar chart's scale runs from the lower of 0 and the least value to the greater of 0 and the most, so a bar never
 * floats; a line's runs over its own values with some air, so its trend shows (its `baseline` is then the box's foot).
 */
export function chartGeometry(kind: "bar" | "line", values: readonly number[], width: number, height: number): { marks: ChartMark[]; baseline: number } {
  const finite = values.map((value) => (Number.isFinite(value) ? value : 0));
  // bars stand on zero; a line shows its trend, so its scale is its own range with a little air above and below
  const most = Math.max(...finite, kind === "bar" ? 0 : -Infinity);
  const least = Math.min(...finite, kind === "bar" ? 0 : Infinity);
  const air = kind === "line" ? (most - least) * 0.18 || Math.abs(most) * 0.1 || 1 : 0;
  // bars all zero have no scale: one is made up, so zero (and the baseline) is the foot of the box, as on any chart of bars that rise
  const top = kind === "bar" && most === least ? 1 : most + air;
  const bottom = least - air;
  const span = top - bottom || 1;
  const yOf = (value: number) => ((top - value) / span) * height;
  const baseline = kind === "bar" ? yOf(0) : height;
  const n = finite.length;
  if (n === 0 || width <= 0 || height <= 0) return { marks: [], baseline: height };
  const slot = width / n;
  if (kind === "bar") {
    const barW = Math.max(2, Math.min(28, slot * 0.56));
    return {
      baseline,
      marks: finite.map((value, i) => {
        const y = yOf(value);
        return { x: slot * i + (slot - barW) / 2, y: Math.min(y, baseline), width: barW, height: Math.max(value === 0 ? 0 : 2, Math.abs(baseline - y)), value };
      }),
    };
  }
  return { baseline, marks: finite.map((value, i) => ({ x: n === 1 ? width / 2 : (width * i) / (n - 1), y: yOf(value), width: 0, height: 0, value })) };
}

/**
 * The widths of the labels under a chart, left to right, in a row `width` wide. A bar stands in the middle of an equal slot, so its label
 * has that slot. A line's points run from end to end, `inset` in from each edge: a middle label is a step wide, centred under its point, and
 * the first and last take what is left at the ends (they align to the edges).
 */
export function chartLabelWidths(kind: "bar" | "line", count: number, width: number, inset: number): number[] {
  // (before the row is measured its width is 0, with no room for the inset: equal slots, as a bar chart's)
  if (kind === "bar" || count < 2 || width <= inset * 2) return Array.from({ length: count }, () => width / count);
  const step = (width - inset * 2) / (count - 1);
  return Array.from({ length: count }, (_, i) => (i === 0 || i === count - 1 ? inset + step / 2 : step));
}

/** Which of a chart's points carry their value printed over them: all of a short chart; of a long one, the first, the last and the highest. */
export function labelledPoints(values: readonly number[]): Set<number> {
  if (values.length <= 7) return new Set(values.map((_, i) => i));
  const highest = values.reduce((best, value, i) => (value > (values[best] ?? -Infinity) ? i : best), 0);
  return new Set([0, values.length - 1, highest]);
}

/** A stat's change, read for its direction only: up, down or neither. The colour stays neutral: up isn't always good. */
export function changeDirection(change: string): "up" | "down" | "none" {
  const lead = change.trim().charAt(0);
  if (lead === "+" || lead === "↑" || lead === "▲") return "up";
  if (lead === "-" || lead === "−" || lead === "–" || lead === "↓" || lead === "▼") return "down";
  return "none";
}

/** How a timeline's step is laid out: its time beside its title, or over it where a wide time or large text leaves no room. */
export function timelineStacks(whens: readonly string[], fontScale: number, room: number): boolean {
  const widest = whens.reduce((n, when) => Math.max(n, [...when].length), 0);
  return fontScale > 1.35 || widest > 9 || room < 260;
}

/** Each component's label for a screen reader, from its own words (the ones a tap or a table reads row by row add their own). */
export function nodeLabel(node: UiNode): string | undefined {
  switch (node.type) {
    case "Place":
      return [node.name, node.address, node.note].filter(Boolean).join(", ");
    case "Map":
      return [node.title, ...node.spots.map((spot, at) => `${spotLetter(at)}, ${spot.name}, ${spot.address}`)].filter(Boolean).join(". ");
    case "Flight":
      return [
        `${node.airline} ${node.number}`,
        t`leaves ${{ from: node.from }} at ${{ departs: node.departs }}`,
        t`arrives ${{ to: node.to }} at ${{ arrives: node.arrives }}`,
        node.price ? node.price : undefined,
      ]
        .filter(Boolean)
        .join(", ");
    case "Stats":
      return node.stats.map((stat) => [`${stat.label}: ${stat.value}`, stat.change].filter(Boolean).join(", ")).join(". ");
    case "Chart":
      return chartLabel(node.kind, node.labels, node.values, node.title);
    case "Link":
      return [node.title, node.summary, node.host].filter(Boolean).join(", ");
    case "Quote":
      return [...node.fields.map((field) => `${field.label}: ${field.value}`), node.body].join(". ");
    case "Table":
      return tableLabel(node.header, node.rows.length, node.caption);
    default:
      return undefined;
  }
}
