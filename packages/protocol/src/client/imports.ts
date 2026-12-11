// The import as a source, the pure side every client and the server share (docs/specs/client-protocol/v1.md, rules 447 to 477): whether a paste can be
// brought in, how it is cut into the parts `source_import` carries, and the fixed words the server writes about it. Nothing here holds a session.

import { utf8Length } from "../json.ts";
import { MAX_HISTORY_BYTES, MAX_HISTORY_PARTS, MAX_IMPORT_BYTES, MAX_IMPORT_PART, MAX_IMPORT_PARTS, type SourceOrigin } from "./frames.ts";

/** How a paste is turned away before it is sent: nothing in it, not well-formed text, or more than the server keeps (rule 448). */
export type PasteProblem = "empty" | "malformed" | "too_large";

/** Why a paste can't be brought in as a source, if it can't: some text that isn't white space alone, well formed, at most 1 MiB of UTF-8 (rule 448). */
export function pasteProblem(text: string): PasteProblem | undefined {
  if (text.trim() === "") {
    return "empty";
  }
  if (!text.isWellFormed()) {
    return "malformed";
  }
  return utf8Length(text) > MAX_IMPORT_BYTES ? "too_large" : undefined;
}

/** How far from the end of a part a cut looks for a line end, in code points: a part ends at a line when one is near, so a reader never meets half a line. */
const LINE_REACH = 1000;

/**
 * The parts `text` goes in, none empty and none longer than `MAX_IMPORT_PART` code points; put together they make `text` exactly. A part ends after the last line
 * end in its last `LINE_REACH` code points when it has one, and otherwise at the limit. Undefined when there would be more than `maxParts`. `text` is well formed.
 * It walks the string once and makes no array of its code points, so a body of megabytes costs a phone no more than its own length.
 */
function cutParts(text: string, maxParts: number): string[] | undefined {
  const parts: string[] = [];
  let from = 0;
  while (from < text.length) {
    const to = partEnd(text, from);
    parts.push(text.slice(from, to));
    if (parts.length > maxParts) {
      return undefined;
    }
    from = to;
  }
  return parts;
}

// Where the part that starts at `from` ends: at `MAX_IMPORT_PART` code points, or just after the last line end among the last `LINE_REACH` of them when more text follows.
function partEnd(text: string, from: number): number {
  let at = from;
  let lineEnd = -1;
  for (let points = 1; at < text.length; points += 1) {
    const code = text.charCodeAt(at);
    at += code >= 0xd800 && code <= 0xdbff && at + 1 < text.length ? 2 : 1;
    lineEnd = code === 10 && points > MAX_IMPORT_PART - LINE_REACH ? at : lineEnd;
    if (points === MAX_IMPORT_PART) {
      return at < text.length && lineEnd >= 0 ? lineEnd : at;
    }
  }
  return at;
}

/**
 * The parts a paste goes in (rule 449), in order, none empty and none longer than `MAX_IMPORT_PART` code points; they put together make the paste
 * exactly, so the `total` is `[...text].length`. A part ends after the last line end in its last `LINE_REACH` code points when it has one, and
 * otherwise at the limit. Undefined for a paste `pasteProblem` turns away.
 */
export function splitPaste(text: string): string[] | undefined {
  return pasteProblem(text) === undefined ? cutParts(text, MAX_IMPORT_PARTS) : undefined;
}

/** Why a history body can't be brought in, if it can't: some text that isn't white space alone, well formed, at most 16 MiB of UTF-8 (change `history_import`). */
export function historyProblem(text: string): PasteProblem | undefined {
  if (text.trim() === "") {
    return "empty";
  }
  if (!text.isWellFormed()) {
    return "malformed";
  }
  return utf8Length(text) > MAX_HISTORY_BYTES ? "too_large" : undefined;
}

/** The parts a history body goes in, cut as `splitPaste` cuts a paste, at most `MAX_HISTORY_PARTS`. Undefined for a body `historyProblem` turns away or one too long for its parts. */
export function splitHistory(text: string): string[] | undefined {
  return historyProblem(text) === undefined ? cutParts(text, MAX_HISTORY_PARTS) : undefined;
}

/** How many lines a paste has for its message (rule 453): those with something in them besides white space, and at least one. */
export function pasteLineCount(text: string): number {
  return Math.max(1, text.split(/\r\n|[\r\n\u2028\u2029]/u).filter((line) => line.trim() !== "").length);
}

const ORIGIN_NAMES: { readonly [Origin in SourceOrigin]: string | undefined } = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  meta: "Meta AI",
  muse: "Muse",
  file: "a file",
  unknown: undefined,
};

/**
 * The words of an import's message (rule 453), fixed copy made from the enumerated origin and the line count alone: `Pasted 148 lines from ChatGPT`,
 * `Pasted 1 line from a file`, `Pasted 12 lines` when the origin is unknown. Nothing the person pasted is in it.
 */
export function importMessageText(from: SourceOrigin, lines: number): string {
  const origin = ORIGIN_NAMES[from];
  return `Pasted ${lines} ${lines === 1 ? "line" : "lines"}${origin === undefined ? "" : ` from ${origin}`}`;
}

/**
 * What the conversation model is told after the message's words (rule 454): where the paste went and what to leave alone. It is said here, beside
 * the paste, and not in every prompt: only a conversation that holds a paste carries it.
 */
export const IMPORT_MODEL_NOTE =
  "A background reading puts it in their Mepedia; neither you nor a task sees its words, so never start a task to read it, say it didn't come through or ask them to send it again. Asked, say it's being read and they can follow it in Tasks; what it held then shows in Mepedia.";

/** The one line the conversation model reads in place of an import's message (rule 454): the message's words in brackets, and where the paste went. */
export function importModelLine(from: SourceOrigin, lines: number): string {
  return `[${importMessageText(from, lines)}; kept as a source, not shown here. ${IMPORT_MODEL_NOTE}]`;
}
