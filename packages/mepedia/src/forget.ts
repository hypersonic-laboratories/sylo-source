// The forget cascade: every row, sentence and block that carried a forgotten note's words cut from the article, in the same write.
//
// It is a privacy promise, so where it is unclear what a line leans on, the line goes: cutting one too many is the safe failure, leaving one
// is not. The article is read as the blocks a reader sees (see `markdown.ts` for fences):
//
// - A row goes when any of its citations is the note.
// - A paragraph is cut sentence by sentence (`sentences.ts`). A sentence carries the footnotes written in it and straight after it; one
//   with none leans on the next cited sentence of its paragraph, as a footnote at the end of a run covers the run, or, after the last
//   cited one, on the cited sentence before it. A paragraph that cites nothing leans on nothing and stays.
// - A list is cut item by item, an item taking its continuation lines and the items nested under it. An uncited item leans on the nearest
//   cited item above it in its nesting, else on the next cited item of the list, else the one before, else on the sentence that introduces
//   the list. An uncited item with cited items under it is a label, and goes only when everything under it has gone.
// - A table is cut row by row as a list is; its header goes when it cites the note, taking the table, or when no row is left under it.
// - A quote, a code block and a footnote definition are each one block: they go when anything in them cites the note (a definition's own
//   label included) or, citing nothing, when the sentence that introduces them does.
// - A heading at any level that cites the note takes everything under it down to the next heading as high (a first-level heading reaches
//   no further than a section's), rows aside; a heading left with nothing under it goes, with the empty headings beneath it.
//
// A citation is matched loosely here, more loosely than the grammar reads one: `[ ^n1 ]` and `[^N1]` cite `n1` as far as forgetting goes.

import { deriveArticle, isRowLine } from "./article.ts";
import { fenceIds } from "./markdown.ts";
import { sentenceSpans } from "./sentences.ts";

export interface ForgetResult {
  readonly article: string;
  /** What left the article: rows, sentences (and items and blocks), and headings that cited the note, each with all it held. */
  readonly cut: { readonly rows: number; readonly sentences: number; readonly sections: number };
}

type Cut = { rows: number; sentences: number; sections: number };
type Refs = ReadonlySet<string>;

const LOOSE_CITATION = /\[\s*\^\s*([^[\]\s]+)\s*\]/g;
const HEADING = /^ {0,3}(#{1,6})(?:\s|$)/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
// The items that can cut a paragraph short (CommonMark): a bullet, or a numbered item from 1, with words after it. Any other number and a dot
// at the start of a wrapped line ("in March\n2019. She told…") is the paragraph going on, as the grammar's reader takes it.
const INTERRUPTING_ITEM = /^\s*(?:[-*+]|0{0,8}1[.)])\s+\S/;
const TABLE_ROW = /^\s*\|/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const QUOTE = /^ {0,3}>/;
const FOOTNOTE_DEFINITION = /^ {0,3}\[\s*\^[^\]]*\]:/;
const NOTHING: Refs = new Set();

/** Every reference cited in a text, loosely spelled or not, lower-cased. */
function refsIn(text: string): Set<string> {
  const refs = new Set<string>();
  for (const match of text.matchAll(LOOSE_CITATION)) {
    refs.add((match[1] ?? "").toLowerCase());
  }
  return refs;
}

type Kind = "blank" | "row" | "heading" | "fence" | "footnote" | "item" | "table" | "quote" | "paragraph";

interface Unit {
  readonly kind: Kind;
  readonly lines: readonly string[];
  /** A heading's level; an item's indent. */
  readonly depth: number;
}

const blank = (line: string): boolean => line.trim() === "";

function indentOf(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === " ") {
      width++;
    } else if (char === "\t") {
      width += 4;
    } else {
      break;
    }
  }
  return width;
}

/** A line that starts a block of its own, so it never continues the paragraph, item or quote before it. */
function startsBlock(line: string, fenced: boolean): boolean {
  return fenced || isRowLine(line) || HEADING.test(line) || FOOTNOTE_DEFINITION.test(line) || QUOTE.test(line) || TABLE_ROW.test(line) || LIST_ITEM.test(line);
}

interface Reader {
  readonly lines: readonly string[];
  readonly fences: readonly number[];
}

const isFenced = (reader: Reader, at: number): boolean => (reader.fences[at] ?? 0) > 0;

/** Where an item or a footnote definition ends: its lazy continuation lines, and paragraphs after a blank line indented past it. */
function continuationEnd(reader: Reader, from: number, indent: number): number {
  let at = from;
  while (at < reader.lines.length) {
    const line = reader.lines[at] ?? "";
    if (!blank(line)) {
      if (startsBlock(line, isFenced(reader, at))) {
        return at;
      }
      at++;
      continue;
    }
    let next = at;
    while (next < reader.lines.length && blank(reader.lines[next] ?? "")) {
      next++;
    }
    const after = reader.lines[next] ?? "";
    if (next >= reader.lines.length || startsBlock(after, isFenced(reader, next)) || indentOf(after) <= indent) {
      return at;
    }
    at = next;
  }
  return at;
}

/** Where a paragraph or a quote ends: at a blank line or a line that starts a block of its own (`keep` excepted). */
function runEnd(reader: Reader, from: number, keep: (line: string) => boolean): number {
  let at = from;
  while (at < reader.lines.length) {
    const line = reader.lines[at] ?? "";
    if (blank(line) || (startsBlock(line, isFenced(reader, at)) && !keep(line))) {
      return at;
    }
    at++;
  }
  return at;
}

/** Where a run of blank lines ends: one unit, so an article of blank lines is a handful of units, not one per line. */
function blankEnd(reader: Reader, from: number): number {
  let end = from;
  while (end < reader.lines.length && !isFenced(reader, end) && blank(reader.lines[end] ?? "")) {
    end++;
  }
  return end;
}

function unitAt(reader: Reader, at: number): { kind: Kind; end: number; depth: number } {
  const line = reader.lines[at] ?? "";
  const fence = reader.fences[at] ?? 0;
  if (fence > 0) {
    let end = at;
    while (end < reader.lines.length && reader.fences[end] === fence) {
      end++;
    }
    return { kind: "fence", end, depth: 0 };
  }
  if (blank(line)) {
    return { kind: "blank", end: blankEnd(reader, at + 1), depth: 0 };
  }
  if (isRowLine(line)) {
    return { kind: "row", end: at + 1, depth: 0 };
  }
  const heading = line.match(HEADING);
  if (heading !== null) {
    return { kind: "heading", end: at + 1, depth: (heading[1] ?? "").length };
  }
  if (FOOTNOTE_DEFINITION.test(line)) {
    return { kind: "footnote", end: continuationEnd(reader, at + 1, 0), depth: 0 };
  }
  if (QUOTE.test(line)) {
    return { kind: "quote", end: runEnd(reader, at + 1, (next) => QUOTE.test(next)), depth: 0 };
  }
  if (TABLE_ROW.test(line)) {
    return { kind: "table", end: at + 1, depth: 0 };
  }
  if (LIST_ITEM.test(line)) {
    const indent = indentOf(line);
    return { kind: "item", end: continuationEnd(reader, at + 1, indent), depth: indent };
  }
  return { kind: "paragraph", end: runEnd(reader, at + 1, (next) => LIST_ITEM.test(next) && !INTERRUPTING_ITEM.test(next)), depth: 0 };
}

function unitsOf(lines: readonly string[]): Unit[] {
  const reader = { lines, fences: fenceIds(lines) };
  const units: Unit[] = [];
  let at = 0;
  while (at < lines.length) {
    const { kind, end, depth } = unitAt(reader, at);
    units.push({ kind, lines: lines.slice(at, end), depth });
    at = end;
  }
  return units;
}

/** What became of one unit: kept, cut, or (a paragraph) kept in part. */
interface Fate {
  cut: boolean;
  /** A paragraph's kept sentences, when some were cut. */
  replaced?: string[];
  /** Counted as a heading that cited the note, rather than as a sentence. */
  section?: boolean;
  /** Under such a heading: counted with it, rows aside. */
  underSection?: boolean;
  /** A paragraph's sentences cut. */
  sentences?: number;
}

/** For each of a run of citation sets, what an uncited one leans on: the next cited one, else the cited one before it, else `fallback`. */
function leaning(own: readonly Refs[], fallback: Refs): Refs[] {
  const next: Refs[] = [];
  let later: Refs | undefined;
  for (let index = own.length - 1; index >= 0; index--) {
    const refs = own[index] ?? NOTHING;
    later = refs.size > 0 ? refs : later;
    next[index] = later ?? NOTHING;
  }
  let earlier: Refs | undefined;
  return own.map((refs, index) => {
    if (refs.size > 0) {
      earlier = refs;
      return refs;
    }
    const ahead = next[index] ?? NOTHING;
    return ahead.size > 0 ? ahead : (earlier ?? fallback);
  });
}

/** A paragraph's sentences each kept or cut; answers its fate and what a block after it would lean on. */
function cutParagraph(unit: Unit, ref: string): { fate: Fate; tail: Refs } {
  const text = unit.lines.join("\n");
  const sentences = sentenceSpans(text).map((span) => text.slice(span.start, span.end));
  const leans = leaning(sentences.map(refsIn), NOTHING);
  const gone = leans.map((refs) => refs.has(ref));
  const tail = leans.at(-1) ?? NOTHING;
  const cutCount = gone.filter(Boolean).length;
  if (cutCount === 0) {
    return { fate: { cut: false }, tail };
  }
  const left = sentences.filter((_, index) => !gone[index]);
  return { fate: left.length === 0 ? { cut: true, sentences: cutCount } : { cut: false, replaced: [left.join(" ")], sentences: cutCount }, tail };
}

/** A list's items (indexes into `units`) each kept or cut, by the rules at the top of this file; answers what the last item leaned on. */
function cutList(units: readonly Unit[], items: readonly number[], leadIn: Refs, ref: string, fates: Fate[]): Refs {
  const own = items.map((at) => refsIn((units[at]?.lines ?? []).join("\n")));
  const parents: number[] = [];
  const stack: number[] = [];
  items.forEach((at, index) => {
    const depth = units[at]?.depth ?? 0;
    while (stack.length > 0 && (units[items[stack.at(-1) ?? 0] ?? 0]?.depth ?? 0) >= depth) {
      stack.pop();
    }
    parents[index] = stack.at(-1) ?? -1;
    stack.push(index);
  });
  const citedBelow = items.map(() => false);
  own.forEach((refs, index) => {
    for (let parent = parents[index] ?? -1; refs.size > 0 && parent >= 0; parent = parents[parent] ?? -1) {
      citedBelow[parent] = true;
    }
  });
  const siblings = leaning(own, leadIn);
  const leans = own.map((refs, index) => {
    if (refs.size > 0) {
      return refs;
    }
    for (let parent = parents[index] ?? -1; parent >= 0; parent = parents[parent] ?? -1) {
      const above = own[parent] ?? NOTHING;
      if (above.size > 0) {
        return above;
      }
    }
    return siblings[index] ?? NOTHING;
  });
  const gone = leans.map((refs, index) => (!citedBelow[index] || (own[index]?.size ?? 0) > 0 ? refs.has(ref) : false));
  // A label goes when everything under it has gone, read from the deepest up; then whatever sits under a cut item goes with it.
  for (let index = items.length - 1; index >= 0; index--) {
    if (citedBelow[index] && (own[index]?.size ?? 0) === 0) {
      gone[index] = parents.every((parent, child) => parent !== index || gone[child]);
    }
  }
  parents.forEach((parent, index) => {
    gone[index] = gone[index] || (parent >= 0 && (gone[parent] ?? false));
  });
  items.forEach((at, index) => {
    fates[at] = { cut: gone[index] ?? false };
  });
  return leans.at(-1) ?? NOTHING;
}

/** A table's rows each kept or cut; the header and delimiter go with the table, or when no row is left under them. */
function cutTable(units: readonly Unit[], rows: readonly number[], leadIn: Refs, ref: string, fates: Fate[]): Refs {
  const text = (at: number): string => (units[at]?.lines ?? []).join("\n");
  const headed = rows.length > 1 && TABLE_DELIMITER.test(text(rows[1] ?? 0));
  const head = headed ? rows.slice(0, 2) : [];
  const body = headed ? rows.slice(2) : [...rows];
  const headRefs = headed ? refsIn(text(rows[0] ?? 0)) : NOTHING;
  const leans = leaning(
    body.map((at) => refsIn(text(at))),
    headRefs.size > 0 ? headRefs : leadIn,
  );
  const whole = headRefs.has(ref);
  const gone = leans.map((refs) => whole || refs.has(ref));
  body.forEach((at, index) => {
    fates[at] = { cut: gone[index] ?? false };
  });
  const headGone = whole || (body.length > 0 && gone.every(Boolean));
  for (const at of head) {
    fates[at] = { cut: headGone };
  }
  return leans.at(-1) ?? headRefs;
}

/** The units, through `end`, that a list or table starting at `start` holds: items with the blank lines between them, or table rows. */
function blockEnd(units: readonly Unit[], start: number): number {
  const kind = units[start]?.kind;
  let end = start + 1;
  while (end < units.length) {
    const next = units[end]?.kind;
    if (next === kind) {
      end++;
      continue;
    }
    if (kind === "item" && next === "blank") {
      let after = end;
      while (units[after]?.kind === "blank") {
        after++;
      }
      if (units[after]?.kind === "item") {
        end = after;
        continue;
      }
    }
    break;
  }
  return end;
}

const headingLevel = (unit: Unit | undefined): number => (unit?.kind === "heading" ? Math.max(2, unit.depth) : 0);

/** Where the part a heading heads ends: the next heading as high, or the end. */
function headedEnd(units: readonly Unit[], at: number): number {
  const level = headingLevel(units[at]);
  let end = at + 1;
  while (end < units.length && !(headingLevel(units[end]) > 0 && headingLevel(units[end]) <= level)) {
    end++;
  }
  return end;
}

const content = (unit: Unit | undefined, fate: Fate | undefined): boolean =>
  unit !== undefined && unit.kind !== "blank" && unit.kind !== "row" && unit.kind !== "heading" && fate?.cut !== true;

/** A heading that cites the note: its part cut whole, the rows in it aside unless they cite the note too. Answers where the part ends. */
function cutHeaded(units: readonly Unit[], at: number, ref: string, fates: Fate[]): number {
  const end = headedEnd(units, at);
  fates[at] = { cut: true, section: true };
  for (let inner = at + 1; inner < end; inner++) {
    const unit = units[inner];
    const cut = unit?.kind !== "row" || refsIn(unit.lines.join("\n")).has(ref);
    fates[inner] = { cut, underSection: true };
  }
  return end;
}

/** A list or a table from `at`: its members each kept or cut. Answers where it ends and what the next block would lean on. */
function cutBlock(units: readonly Unit[], at: number, leadIn: Refs, ref: string, fates: Fate[]): { end: number; tail: Refs } {
  const kind = units[at]?.kind;
  const end = blockEnd(units, at);
  const members = Array.from({ length: end - at }, (_, offset) => at + offset).filter((index) => units[index]?.kind === kind);
  const tail = kind === "item" ? cutList(units, members, leadIn, ref, fates) : cutTable(units, members, leadIn, ref, fates);
  return { end, tail };
}

/** A unit standing alone, kept or cut; answers what the next block would lean on. */
function cutSingle(unit: Unit, at: number, leadIn: Refs, ref: string, fates: Fate[]): Refs {
  if (unit.kind === "paragraph") {
    const { fate, tail } = cutParagraph(unit, ref);
    fates[at] = fate;
    return tail;
  }
  const own = refsIn(unit.lines.join("\n"));
  if (unit.kind === "row") {
    fates[at] = { cut: own.has(ref) };
    return leadIn;
  }
  if (unit.kind === "fence" || unit.kind === "quote" || unit.kind === "footnote") {
    const leans = own.size > 0 ? own : leadIn;
    fates[at] = { cut: leans.has(ref) };
    return leans;
  }
  return unit.kind === "heading" ? NOTHING : leadIn;
}

/** Each unit kept or cut, front to back. */
function decide(units: readonly Unit[], ref: string): Fate[] {
  const fates: Fate[] = units.map(() => ({ cut: false }));
  let leadIn: Refs = NOTHING;
  let at = 0;
  while (at < units.length) {
    const unit = units[at];
    if (unit === undefined) {
      break;
    }
    if (unit.kind === "heading" && refsIn(unit.lines.join("\n")).has(ref)) {
      at = cutHeaded(units, at, ref, fates);
      leadIn = NOTHING;
    } else if (unit.kind === "item" || unit.kind === "table") {
      const { end, tail } = cutBlock(units, at, leadIn, ref, fates);
      at = end;
      leadIn = tail;
    } else {
      leadIn = cutSingle(unit, at, leadIn, ref, fates);
      at++;
    }
  }
  dropEmptiedHeadings(units, fates);
  return fates;
}

/** A heading that had something under it and has nothing left goes, with the headings beneath it. */
function dropEmptiedHeadings(units: readonly Unit[], fates: Fate[]): void {
  units.forEach((unit, at) => {
    if (unit.kind !== "heading" || fates[at]?.cut === true) {
      return;
    }
    const end = headedEnd(units, at);
    const inner = Array.from({ length: end - at - 1 }, (_, offset) => at + 1 + offset);
    const had = inner.some((index) => content(units[index], undefined));
    if (!had || inner.some((index) => content(units[index], fates[index]))) {
      return;
    }
    for (const index of [at, ...inner]) {
      if (units[index]?.kind === "heading") {
        fates[index] = { cut: true };
      }
    }
  });
}

/** What one unit's fate adds to the count: a heading that cited the note is a section (what it held is counted with it, rows aside). */
function counted(unit: Unit, fate: Fate | undefined): Partial<Cut> {
  if (fate?.section === true) {
    return { sections: 1 };
  }
  if (unit.kind === "row") {
    return { rows: fate?.cut === true ? 1 : 0 };
  }
  if (fate?.underSection === true || unit.kind === "heading" || unit.kind === "blank") {
    return {};
  }
  return { sentences: fate?.sentences ?? (fate?.cut === true ? 1 : 0) };
}

function count(units: readonly Unit[], fates: readonly Fate[]): Cut {
  const cut: Cut = { rows: 0, sentences: 0, sections: 0 };
  units.forEach((unit, at) => {
    const add = counted(unit, fates[at]);
    cut.rows += add.rows ?? 0;
    cut.sentences += add.sentences ?? 0;
    cut.sections += add.sections ?? 0;
  });
  return cut;
}

/** The cascade itself; `forgetCitation` in write.ts is its name in the package. */
export function cutCitation(article: string, ref: string): ForgetResult {
  const lines = article.split("\n");
  const units = unitsOf(lines);
  const key = ref.trim().toLowerCase();
  const fates = decide(units, key);
  const kept: string[] = [];
  units.forEach((unit, at) => {
    const fate = fates[at];
    for (const line of fate?.replaced ?? (fate?.cut === true ? [] : unit.lines)) {
      kept.push(line);
    }
  });
  const text = kept.join("\n");
  return { article: deriveArticle(text).canonical ?? text.replace(/\n{3,}/g, "\n\n").trim(), cut: count(units, fates) };
}
