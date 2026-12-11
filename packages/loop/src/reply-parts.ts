// A task's reply as the person reads it (the commands spec, rule 82): whole, in as many messages as it takes. `fitReport` cuts what a model reads; the
// person's chat is never cut that way. Each part is a message of its own, cut where a paragraph ends (else a line, else a space, else a letter), holding at
// most one block (the client protocol, rule 270); a code fence longer than a part is closed at its cut and opened again, as written, in the next.
import { MAX_TEXT } from "@sylo/protocol/client/frames";
import { findUiBlocks } from "@sylo/protocol/client/ui";

/** The longest part, in UTF-16 units (so in code points too): a message's text, less room for the quote of a late ask the first part may open with. */
export const REPLY_PART_CHARS = MAX_TEXT - 400;
/** The most messages one reply takes: past it, the reply ends at a boundary of its last part with a plain line that it was too long. */
export const MAX_REPLY_PARTS = 8;
/** What the line that a reply was too long may take of its last part. */
export const TOO_LONG_ROOM = 400;
/** The longest opening line a fence cut in two is opened again with, and the longest marker it is closed with; a longer fence is read as plain text. */
const MAX_REOPEN_LINE = 200;
const MAX_FENCE_MARKER = 20;

/** The part of a task's reply a message id is, for the run `runId`: 2 and on for `reply-<run>-<n>`; undefined for any other id (part 1 has the run's own id or a slot). */
export function replyPartOf(messageId: string, runId: string): number | undefined {
  const prefix = `reply-${runId}-`;
  if (!messageId.startsWith(prefix)) {
    return undefined;
  }
  const part = messageId.slice(prefix.length);
  return /^[1-9]\d{0,2}$/u.test(part) && Number(part) >= 2 ? Number(part) : undefined;
}

/** A stretch of the reply: from `start` to `end` of its text, with the fence lines a cut inside a fence adds before and after it. */
interface Unit {
  readonly start: number;
  readonly end: number;
  /** The fence's opening line, again, before a stretch that begins inside a fence the cut before it closed. */
  readonly reopen?: string;
  /** The fence's closing line, added after a stretch that ends inside a fence. */
  readonly close?: string;
}

interface Part extends Unit {
  readonly block: boolean;
}

/** A code fence: its opening line, the marker that closes it, and where its contents run (after the opening line, up to its closing line or the end). */
interface Fence {
  readonly start: number;
  readonly end: number;
  readonly line: string;
  readonly marker: string;
  readonly body: number;
  readonly bodyEnd: number;
}

/**
 * `text` as the messages it is said in, in order: one when it fits, else parts of at most `REPLY_PART_CHARS`. Past `MAX_REPLY_PARTS` the last part
 * ends with `tooLong`. Pure, so a restart that says the reply again cuts it the same way under the same ids.
 */
export function replyParts(text: string, tooLong: string): string[] {
  const whole = text.trim();
  if (whole === "") {
    return [];
  }
  const blocks = findUiBlocks(whole, true);
  if (whole.length <= REPLY_PART_CHARS && blocks.length <= 1) {
    return [whole];
  }
  // A fence whose opening line or marker is too long to repeat at the head of a part is read as plain text: it is cut as words are, never reopened.
  const fences = fenced(whole).filter((fence) => fence.line.length <= MAX_REOPEN_LINE && fence.marker.length <= MAX_FENCE_MARKER);
  const shut = [...fences, ...blocks.map((span) => ({ start: span.start, end: span.end }))];
  const starts = blocks.map((span) => span.start);
  const holdsBlock = (unit: Unit) => starts.some((at) => at >= unit.start && at < unit.end);
  const units = pieces(whole, shut, starts).flatMap((piece) => smaller(whole, piece, fences, REPLY_PART_CHARS - TOO_LONG_ROOM));
  const said = pack(units.map((unit) => ({ ...unit, block: holdsBlock(unit) })))
    .map((part) => partText(whole, part))
    .filter((part) => part.trim() !== "");
  if (said.length <= MAX_REPLY_PARTS) {
    return said;
  }
  const kept = said.slice(0, MAX_REPLY_PARTS);
  kept[MAX_REPLY_PARTS - 1] = `${kept[MAX_REPLY_PARTS - 1]}\n\n${tooLong}`;
  return kept;
}

/** The stretches gathered into parts in order, each as long as its room allows, one block a part. */
function pack(units: readonly Part[]): Part[] {
  const parts: Part[] = [];
  let open: Part | undefined;
  for (const unit of units) {
    const room = parts.length === MAX_REPLY_PARTS - 1 ? REPLY_PART_CHARS - TOO_LONG_ROOM : REPLY_PART_CHARS;
    if (open !== undefined && joins(open, unit, room)) {
      open = { ...open, end: unit.end, block: open.block || unit.block, ...(unit.close === undefined ? {} : { close: unit.close }) };
      continue;
    }
    if (open !== undefined) {
      parts.push(open);
    }
    open = unit;
  }
  return open === undefined ? parts : [...parts, open];
}

/** Whether `unit` joins the part `open`: it fits, it holds no second block, and neither is a stretch of a fence the cut closed or opened again. */
function joins(open: Part, unit: Part, room: number): boolean {
  if (open.close !== undefined || unit.reopen !== undefined || (unit.block && open.block)) {
    return false;
  }
  return lengthOf({ ...open, end: unit.end, ...(unit.close === undefined ? {} : { close: unit.close }) }) <= room;
}

/** A part's words: no blank lines before it and no white space after, but the indentation of its first line kept (a nested list item, indented code). */
function partText(text: string, part: Unit): string {
  const words = text
    .slice(part.start, part.end)
    .replace(/^(?:[ \t]*\n)+/u, "")
    .trimEnd();
  return `${part.reopen === undefined ? "" : `${part.reopen}\n`}${words}${part.close === undefined ? "" : `\n${part.close}`}`;
}

function lengthOf(part: Unit): number {
  return part.end - part.start + (part.reopen === undefined ? 0 : part.reopen.length + 1) + (part.close === undefined ? 0 : part.close.length + 1);
}

/** The code fences of `text`, each from its opening line to the end of its closing one (or of the text, when it never closes). */
function fenced(text: string): Fence[] {
  const fences: Fence[] = [];
  let at = 0;
  let open: { start: number; line: string; marker: string } | undefined;
  for (const line of text.split("\n")) {
    const end = at + line.length;
    const found = /^ {0,3}(`{3,}|~{3,})/u.exec(line) as RegExpExecArray | null;
    const fence = found === null ? undefined : found[1];
    if (open === undefined && fence !== undefined) {
      open = { start: at, line, marker: fence };
    } else if (open !== undefined && fence !== undefined && fence[0] === open.marker[0] && fence.length >= open.marker.length && line.trim() === fence) {
      fences.push({ start: open.start, end, line: open.line, marker: open.marker, body: open.start + open.line.length + 1, bodyEnd: at });
      open = undefined;
    }
    at = end + 1;
  }
  if (open !== undefined) {
    fences.push({ start: open.start, end: text.length, line: open.line, marker: open.marker, body: open.start + open.line.length + 1, bodyEnd: text.length });
  }
  return fences;
}

/**
 * `text` cut at each paragraph break that is not inside one of `shut`, and before each block in `starts` (two blocks a single line apart are two
 * stretches). A break's blank lines go; the indentation of the line after it stays.
 */
function pieces(text: string, shut: readonly { start: number; end: number }[], starts: readonly number[]): Unit[] {
  const cuts: { at: number; from: number }[] = [];
  for (const found of text.matchAll(/\n[ \t]*\n(?:[ \t]*\n)*/gu)) {
    const at = found.index;
    if (!shut.some((range) => at > range.start && at < range.end)) {
      cuts.push({ at, from: at + found[0].length });
    }
  }
  for (const at of starts) {
    if (at > 0 && !cuts.some((cut) => cut.from === at)) {
      cuts.push({ at, from: at });
    }
  }
  cuts.sort((a, b) => a.at - b.at);
  const out: Unit[] = [];
  let from = 0;
  for (const cut of cuts) {
    if (cut.at > from) {
      out.push({ start: from, end: cut.at });
    }
    from = Math.max(from, cut.from);
  }
  out.push({ start: from, end: text.length });
  return out;
}

/**
 * A stretch longer than `most` cut at its last line break within it, else its last space, else at a letter's boundary. A cut inside a fence closes
 * the fence there and opens it again, with its own opening line, in the next stretch, so each part shows its piece as code; the lines it adds count.
 */
function smaller(text: string, piece: Unit, fences: readonly Fence[], most: number): Unit[] {
  // Room for the closing line a cut inside a fence adds: the longest marker and its line break.
  const closing = fences.reduce((longest, fence) => Math.max(longest, fence.marker.length + 1), 0);
  const inside = (at: number) => fences.find((fence) => at > fence.start && at < fence.bodyEnd);
  const out: Unit[] = [];
  let { start } = piece;
  let reopen: string | undefined;
  // Every cut moves on by a letter at least (`cutAt`), so this ends within as many rounds as the stretch has units; the guard only says so in code.
  for (let round = 0; ; round++) {
    const room = most - (reopen?.length ?? -1) - 1;
    if (piece.end - start <= room || round > piece.end - piece.start) {
      out.push({ start, end: piece.end, ...(reopen === undefined ? {} : { reopen }) });
      return out;
    }
    const { end, held } = fenceCut(text, start, room - closing, inside);
    out.push({ start, end, ...(reopen === undefined ? {} : { reopen }), ...(held === undefined ? {} : { close: held.marker }) });
    // The line break or space the cut stood at is the cut's own; the next stretch starts after it.
    const at = text.charAt(end);
    start = end + (at === "\n" || at === " " ? 1 : 0);
    reopen = held?.line;
  }
}

/** Where a stretch from `start` ends within `most`, and the fence it ends inside, if any. A cut on a fence's own opening line goes before the fence instead. */
function fenceCut(text: string, start: number, most: number, inside: (at: number) => Fence | undefined): { end: number; held: Fence | undefined } {
  const end = start + cutAt(text, start, most);
  const held = inside(end);
  return held !== undefined && end < held.body && held.start > start ? { end: held.start, held: undefined } : { end, held };
}

/** Where a stretch from `start` is cut within `most`: its last line break past the middle, else its last space past it, else the last letter boundary. */
function cutAt(text: string, start: number, room: number): number {
  const most = Math.max(1, room);
  const head = text.slice(start, start + most);
  const line = head.lastIndexOf("\n");
  if (line > most / 2) {
    return line;
  }
  const space = head.lastIndexOf(" ");
  return space > most / 2 ? space : letterCut(text, start, most);
}

type Segment = { readonly segment: string; readonly index: number };
type SegmenterClass = new (locales: undefined, options: { granularity: "grapheme" }) => { segment(input: string): Iterable<Segment> };
/** `Intl.Segmenter` where the runtime has it (Workers and Node do): a forced cut then falls between two letters, never inside an emoji or before a mark. */
const Segmenter: SegmenterClass | undefined = typeof Intl === "undefined" ? undefined : (Reflect.get(Intl, "Segmenter") as SegmenterClass | undefined);
/** What attaches to the letter before it: a combining mark, a joiner, a variation selector, a skin tone, a tag, or the second half of a surrogate pair. */
const ATTACHES = /^(?:\p{M}|‍|[︀-️]|[\u{1F3FB}-\u{1F3FF}]|[\u{E0020}-\u{E007F}]|[\uDC00-\uDFFF])/u;

/** The last letter (grapheme) boundary at or before `most` units from `start`; never 0, and never between the halves of a surrogate pair. */
function letterCut(text: string, start: number, most: number): number {
  if (Segmenter !== undefined) {
    let last = 0;
    for (const { index } of new Segmenter(undefined, { granularity: "grapheme" }).segment(text.slice(start, start + most + 32))) {
      if (index > most) {
        break;
      }
      last = index;
    }
    if (last > 0) {
      return last;
    }
  }
  let cut = most;
  while (cut > 1 && (ATTACHES.test(text.slice(start + cut)) || text.charAt(start + cut - 1) === "‍")) {
    cut--;
  }
  // A letter longer than the room (a run of marks on one base) is cut between code points, never inside one.
  return /[\uDC00-\uDFFF]/u.test(text.charAt(start + cut)) ? cut + 1 : cut;
}
