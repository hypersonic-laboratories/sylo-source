// What an import as a source says in words of the server's own: the message it commits to the conversation, the line the conversation model
// reads in that message's place, and the run's title and steps (client protocol, rules 453, 454 and 456). Pure. Every word here is fixed copy
// made from the origin's word and counts alone; nothing the person pasted is ever written into any of it.

import { IMPORT_MODEL_NOTE } from "@sylo/protocol/client/imports";
import type { ImportOrigin } from "./sources.ts";

const ORIGIN_NAMES: Readonly<Record<ImportOrigin, string | undefined>> = Object.freeze({
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  meta: "Meta AI",
  muse: "Muse",
  file: "a file",
  unknown: undefined,
});

// A line ends at \n, \r\n, \r, U+2028 or U+2029 (rule 453).
const LINE_END = /\r\n|[\n\r\u2028\u2029]/u;

/** The lines of a paste that hold something besides white space (at least 1 for any paste the server keeps). */
export function pasteLines(body: string): number {
  let lines = 0;
  for (const line of body.split(LINE_END)) {
    if (line.trim() !== "") {
      lines += 1;
    }
  }
  return lines;
}

/** The import message's words (rule 453): `Pasted 148 lines from ChatGPT`, `Pasted 1 line from a file`, and for an unknown origin `Pasted 5 lines`. */
export function importMessageText(from: ImportOrigin, lines: number): string {
  const origin = ORIGIN_NAMES[from];
  return `Pasted ${lines} ${lines === 1 ? "line" : "lines"}${origin === undefined ? "" : ` from ${origin}`}`;
}

const FIXED_MESSAGE = /^Pasted [1-9][0-9]{0,6} lines?(?: from (?:ChatGPT|Claude|Gemini|Meta AI|Muse|a file))?$/u;

/**
 * The one line the conversation model reads in the place of an import message (rule 454): the message's own fixed words in brackets and what
 * the model is to know after a semicolon. Words that are not the fixed copy (they never are, for a message of the server's) read as a paste
 * of no stated size, so no other text can reach the model through this.
 */
export function importModelLine(text: string): string {
  return `[${FIXED_MESSAGE.test(text) ? text : "Pasted text"}; kept as a source, not shown here. ${IMPORT_MODEL_NOTE}]`;
}

/** The run's title (rule 456). */
export function importRunTitle(from: ImportOrigin): string {
  const origin = ORIGIN_NAMES[from];
  return origin === undefined || from === "file" ? "Adding memories" : `Adding memories from ${origin}`;
}

/** The run's brief (rule 456). */
export const IMPORT_RUN_BRIEF = "Reading what you pasted and keeping what is about you";
/** The step while chunks are read (rule 456). */
export const IMPORT_STEP_READING = "Reading the paste";
/** The step while the facts' subjects are filed. */
export const IMPORT_STEP_FILING = "Filing them";
/** The label a reading waits under for the keys. */
export const IMPORT_WAITING_LABEL = "Open Sylo to finish reading what you pasted";

export function importFoundStep(facts: number): string {
  return facts === 0 ? "Found no facts about you" : `Found ${facts} ${facts === 1 ? "fact" : "facts"}`;
}

export function importFiledStep(subjects: number): string {
  return subjects === 0 ? "They are in your Mepedia" : `Filed under ${subjects} ${subjects === 1 ? "subject" : "subjects"}`;
}
