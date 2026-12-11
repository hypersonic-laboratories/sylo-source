/**
 * The words under a task's title once it is over, from one place for every screen and every source of the task (live, restored, the journal's read): the
 * one line of what it found, and a short paragraph that goes on from it. Pure, so web and Android say the same words of the same record.
 *
 *   headWords({ summary, debrief, closing })   // { line?, summary? }
 *
 * `closing` is the whole message the task closed with (task.ts `closingOf`), raw: its Markdown and its laid-out blocks (`sylo-ui`) are read here, as the
 * chat reads them, so a table or a list is structure and is never joined into a sentence. The line is the stored one-line summary when it reads as words,
 * else the reply's first sentence (an old record can hold the fence's tag, which is no words). The paragraph is the first run of prose that is not the line
 * said again. The only cut is the screen's line limit (`HEAD_LINES`); the words never carry one.
 */

import { findUiBlocks, uiPlainText, validateUiBlock } from "@sylo/protocol/client/ui";
import { parseBlocks, plainLine } from "../../fx/markdown";
import { sentencesOf } from "../../fx/sentences";
import type { Written } from "../things/runs";

/** How many lines the head's two texts may take on screen: the one place either is cut, the same on every platform. */
export const HEAD_LINES = { outcome: 3, summary: 4 } as const;

/** The paragraph's room: whole sentences up to this many, and this many characters (its first sentence is always whole). */
const MAX_SENTENCES = 3;
const MAX_CHARS = 320;

/** A line reads as words a person wrote when it has a space, ends in a stop or opens with a capital, a digit or a currency sign: a lone lowercase token (a fence's tag, "sylo-ui") does not. */
const readsAsWords = (line: string): boolean => /\s/u.test(line) || /[.!?\u2026]$/u.test(line) || /^[\p{Lu}\p{N}\p{Sc}]/u.test(line);

/** A stored one-line summary as shown: one plain line, and none when it is empty or no words. */
export function outcomeWords(summary: string | undefined): string | undefined {
  const line = summary === undefined ? "" : plainLine(summary).trim();
  return line !== "" && readsAsWords(line) ? line : undefined;
}

/** A part of a message: prose a person reads as a sentence, or structure (a table, a list, code, a component) that is never made into one. */
export type Part = {
  readonly kind: "prose" | "structure";
  readonly text: string;
  /** Prose that introduces what follows it (a list or a table) rather than saying something itself. */
  readonly intro?: true;
  /** A heading: structure, but its words are a line a reply may be said by. */
  readonly heading?: true;
  /** For a table or a laid-out component: the lines of its cells as a record that flattened it would have kept them ("Capital · Year"), never words. */
  readonly cells?: readonly string[];
};

/** Whether prose ends with a colon and is followed by a component: it introduces it. */
const introduces = (text: string, next: string | undefined): boolean => next !== undefined && next !== "Text" && text.trim().endsWith(":");

/** The lines of a laid-out block's plain text: what a record that flattened it kept as its words. */
const cellLines = (body: string): string[] =>
  uiPlainText(body)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** The parts of a laid-out block in order: its text components are prose, every other component structure. */
function blockParts(body: string, open: boolean): Part[] {
  const reading = validateUiBlock(body, { open });
  if (reading.kind === "waiting") return [];
  // a block cut off (still open) or one nothing of can be drawn reads as the plain text of its cells: only a finished block's text is prose
  if (reading.kind === "text") return open ? [{ kind: "structure", text: "", cells: cellLines(body) }] : [{ kind: "prose", text: reading.text }];
  // the lines of its text components are words, not cells
  const texts = new Set(reading.root.children.flatMap((node) => (node.type === "Text" ? node.text.split("\n").map((line) => line.trim()) : [])));
  return reading.root.children.map(
    (node, i, all): Part =>
      node.type === "Text"
        ? { kind: "prose", text: node.text, ...(introduces(node.text, all[i + 1]?.type) ? { intro: true as const } : null) }
        : { kind: "structure", text: "", cells: cellLines(body).filter((line) => !texts.has(line)) },
  );
}

/** The parts of Markdown in order: a paragraph is prose, a heading, list, table, code and rule are structure. */
function markdownParts(markdown: string): Part[] {
  return parseBlocks(markdown).map((block): Part => {
    if (block.kind === "h") return { kind: "structure", text: block.spans.map((span) => span.text).join(""), heading: true };
    if (block.kind === "table") {
      const row = (cells: readonly { text: string }[][]) => cells.map((cell) => cell.map((span) => span.text).join("")).join(" · ");
      return { kind: "structure", text: "", cells: [row(block.head), ...block.rows.map(row)] };
    }
    if (block.kind !== "p") return { kind: "structure", text: "" };
    const text = block.spans.map((span) => span.text).join("");
    return { kind: "prose", text, ...(block.leadIn || text.trim().endsWith(":") ? { intro: true as const } : null) };
  });
}

/** A message as its parts, in order: what stands outside a laid-out block read as Markdown, what stands inside it as the block's components. */
export function partsOf(raw: string): Part[] {
  const parts: Part[] = [];
  let from = 0;
  for (const span of findUiBlocks(raw, true)) {
    parts.push(...markdownParts(raw.slice(from, span.start)), ...blockParts(span.body, span.open));
    from = span.end;
  }
  parts.push(...markdownParts(raw.slice(from)));
  return parts;
}

/** A text as compared: case, quotes, a closing stop or ellipsis and spacing aside. */
const bare = (text: string): string =>
  text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[‘’]/gu, "'")
    .replace(/[“”]/gu, '"')
    .replace(/[\s.!?\u2026]+$/u, "")
    .replace(/\s+/gu, " ")
    .trim();

/** The shortest overlap that makes a sentence the line's own: a cut line (cut at 160 characters) is a prefix of its sentence, or the other way round. */
const SHARED = 12;

/** Whether `sentence` says what `line` says: the same after normalization, or one a whole-word prefix of the other. */
function saysLine(sentence: string, line: string): boolean {
  const a = bare(sentence);
  const b = bare(line);
  if (a === "" || b === "") return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= SHARED && long.startsWith(short) && /^[\s.!?,;:\u2026-]/u.test(long.slice(short.length));
}

const tokens = (text: string): string[] => bare(text).match(/[\p{L}\p{N}]+/gu) ?? [];
const figures = (words: readonly string[]): string => [...new Set(words.filter((t) => /\p{N}/u.test(t)))].sort().join(" ");

/**
 * Whether `text` says nothing beyond `other`: the same words, whole words of it in a row, or a near copy (most of its words shared both ways, and the same figures:
 * a price, a time or a date that differs is something new). A text that only begins with `other` and goes on is not covered.
 */
export function coveredBy(text: string, other: string): boolean {
  const ta = tokens(text);
  const tb = tokens(other);
  if (ta.length === 0 || tb.length === 0 || figures(ta) !== figures(tb)) return false;
  const a = ta.join(" ");
  const b = tb.join(" ");
  if (a === b || (ta.length >= 3 && ` ${b} `.includes(` ${a} `))) return true;
  if (ta.length < 4 || tb.length < 4) return false;
  const inB = new Set(tb);
  const shared = new Set(ta.filter((t) => inB.has(t))).size;
  return shared / Math.max(new Set(ta).size, inB.size) >= 0.8;
}

/** Whether `text` holds a sentence that none of `others` already says: when it does not, showing it would be saying the same thing again. */
export function addsBeyond(text: string, others: readonly (string | undefined)[]): boolean {
  const said = others.filter((o): o is string => o !== undefined && o.trim() !== "");
  return sentencesOf(plainLine(text).trim()).some(
    (sentence) => !said.some((o) => coveredBy(sentence, plainLine(o)) || sentencesOf(plainLine(o)).some((x) => coveredBy(sentence, x))),
  );
}

/** The words of a part's sentences once the ones that are the line again are off its front; none when nothing is left. */
function afterLine(text: string, line: string | undefined): string[] {
  const sentences = sentencesOf(text);
  if (line === undefined) return sentences;
  let drop = 0;
  while (drop < sentences.length && saysLine(sentences[drop] as string, line)) drop++;
  return sentences.slice(drop);
}

/** The paragraph: whole sentences, up to the room it has. */
function paragraphOf(sentences: readonly string[]): string {
  let out = "";
  for (const sentence of sentences.slice(0, MAX_SENTENCES)) {
    const next = out === "" ? sentence : `${out} ${sentence}`;
    if (out !== "" && next.length > MAX_CHARS) break;
    out = next;
  }
  return out;
}

/** `whole`: the paragraph is the task's own account (rule 874), which is said nowhere else and is never cut on screen. */
export type EndedHead = { readonly line?: string; readonly summary?: string; readonly whole?: true };

/**
 * The head of a task that is over. `summary` is the stored one line (rule 634), `debrief` its own account (rule 874), `closing` the whole message it closed with.
 * The line is the summary when it reads as words, else the first sentence of the closing's first prose. The paragraph is the debrief, else the closing's first
 * prose that goes on past the line; a prose that only introduces structure (ends in ":") is not one, and a reply that is a table or a list alone has none.
 */
export function headWords(input: {
  readonly summary?: string | undefined;
  readonly debrief?: string | undefined;
  readonly closing?: string | undefined;
}): EndedHead {
  const parts = input.closing === undefined ? [] : partsOf(input.closing);
  const prose = parts.filter((part) => part.kind === "prose").map((part) => ({ text: plainLine(part.text).trim(), intro: part.intro === true }));
  // the stored line is the reply's first sentence (rule 634); what it must never be is a table's cells joined, or a fence's tag, which a record from before the
  // server read a laid-out block as its words kept: such a line is replaced by the reply's own first sentence. A stored line that is the start of a sentence of the
  // reply (the record cut it at an abbreviation or at its 160 characters) is replaced by the whole sentence
  const said = [
    ...prose.filter((part) => !part.intro).flatMap((part) => sentencesOf(part.text)),
    ...parts.filter((part) => part.heading === true).map((part) => plainLine(part.text).trim()),
  ];
  const cells = parts.flatMap((part) => part.cells ?? []);
  const stored = outcomeWords(input.summary);
  // a record keeps a table's cells with the separator the server's reader gave them (a pipe for Markdown, a dot for a laid-out table): the two are one here
  const apart = (text: string) => text.replace(/\s*[|·]\s*/gu, " · ").trim();
  const flattened = stored !== undefined && cells.some((cell) => saysLine(apart(cell), apart(stored)));
  const match = stored === undefined ? undefined : said.find((sentence) => saysLine(sentence, stored));
  const storedLine = stored === undefined || flattened ? undefined : match !== undefined && bare(match).length > bare(stored).length ? match : stored;
  const line = storedLine ?? sentencesOf(prose.find((part) => part.text !== "" && !part.intro)?.text ?? "")[0];
  const debrief = input.debrief?.trim();
  const sources = debrief !== undefined && debrief !== "" ? [{ text: debrief, intro: false }] : prose;
  for (const { text, intro } of sources) {
    if (text === "" || intro) continue;
    const rest = afterLine(text, line);
    if (rest.length === 0) continue;
    // its own account is whole, however long (rule 874); a reply's prose is cut to whole sentences
    return debrief === undefined || debrief === ""
      ? { ...(line === undefined ? null : { line }), summary: paragraphOf(rest) }
      : { ...(line === undefined ? null : { line }), summary: rest.join(" "), whole: true as const };
  }
  return line === undefined ? {} : { line };
}

/** The one line of an ended task as a list row says it: the head's own (`headWords`), from the same stored line and closing message. */
export const endedLine = (summary: string | undefined, closing: string | undefined): string | undefined => headWords({ summary, closing }).line;

/**
 * What a task that ended done closed with, whole and raw (its Markdown and laid-out blocks as written): the last chat message of the run, else (a task that
 * reports to the conversation posts none of its own, rule 82) the closing message the run's record keeps as a `wrote` step (rule 849), its whole words, else
 * its label when that is the whole message (the record gives `words` only when the label cut some away, so a label ending in "…" is a cut one) and reads as
 * words. One source for the live book, the restored book and the journal's read, so no device sees a finished task with other closing words than another.
 */
export function closingOf(
  chat: readonly Written[],
  steps: readonly { readonly kind?: string | undefined; readonly words?: string | undefined; readonly label: string }[] | undefined,
): string | undefined {
  const posted = chat.at(-1);
  if (posted !== undefined) return posted.raw ?? posted.text;
  const wrote = steps?.findLast((s) => s.kind === "wrote");
  if (wrote === undefined) return undefined;
  if (wrote.words !== undefined && wrote.words.trim() !== "") return wrote.words;
  const label = plainLine(wrote.label);
  return !label.endsWith("\u2026") && readsAsWords(label) ? label : undefined;
}
