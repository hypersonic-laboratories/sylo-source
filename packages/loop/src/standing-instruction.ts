// The one checker of a standing instruction (`keepInstruction`): words that set how their Sylo works for this person from now on, kept as a line of the brief's `instruction` section.
// The model only proposes the line (in the person's own voice, whole) and the person's exact words it rests on; this checks them in code and never rewrites a word of the line.
// A one-off ask is never one, an instruction rests on the person's own typed or dictated words alone, and the rails code holds (a payment, a card, a password, a code, the Vault)
// are never moved by one.
import { estimateTokens } from "@sylo/protocol/tokens";
import { MAX_BRIEF_ENTRY_TOKENS } from "./brief.ts";
import type { InstructionReceipt } from "./code-reply.ts";
import { groundingForm, oneLine } from "./extract.ts";
import { isCardOrBankNumber, isCode, type KeepContext, type KeepSource } from "./keep.ts";
import { hasStandingCue, isOneOff, namesRail } from "./standing-cue.ts";

/** What the writer proposed over the person's words: add a line, replace line `n` of `<standing>` with a whole new line, drop line `n`, or say line `n` again. `rail` is the writer's mark that following it would move a rail. */
export type InstructionProposal =
  | { readonly kind: "add"; readonly text: string; readonly quote: string; readonly rail: boolean }
  | { readonly kind: "replace"; readonly n?: number; readonly text: string; readonly quote: string; readonly rail: boolean }
  | { readonly kind: "drop"; readonly n?: number; readonly quote: string; readonly rail: boolean }
  | { readonly kind: "same"; readonly n?: number; readonly quote: string; readonly rail: boolean };

/** One standing instruction line the brief holds, with its id. */
export interface InstructionRow {
  readonly id: number;
  readonly text: string;
}

/** What to do about one proposal, decided in code: write a line, or say a fixed receipt, or do and say nothing. */
export type InstructionDecision =
  | { readonly do: "add"; readonly text: string }
  | { readonly do: "replace"; readonly row: InstructionRow; readonly text: string }
  | { readonly do: "drop"; readonly row: InstructionRow }
  | { readonly do: "same"; readonly row: InstructionRow }
  | { readonly do: "say"; readonly receipt: InstructionReceipt }
  | { readonly do: "nothing" };

/** What became of an instruction the host checked and wrote: the receipt code tells the person, or nothing to tell. */
export type InstructionKept = { readonly told: InstructionReceipt } | { readonly told?: undefined };

export { namesRail };

const MIN_INSTRUCTION_POINTS = 6;
const THE_USER = /(?:^|[^\p{L}])(?:the\s+user|the\s+person)(?![\p{L}])|\{user\}/iu;
const SHORT_WORD = 4;

/** The line as it is stored: the first letter upper-cased and one closing `.` when it ends without `.`, `!` or `?`. The only two changes code ever makes to it. */
export function normalisedLine(text: string): string {
  const line = text.trim();
  const cased = line.charAt(0).toUpperCase() + line.slice(1);
  return /[.!?]$/u.test(cased) ? cased : `${cased}.`;
}

/** A word as lines are compared: lower case, no possessive, no plural `s`. */
const stem = (word: string): string => {
  const bare = groundingForm(word).replace(/['’]s$/u, "");
  return bare.length > 4 && bare.endsWith("s") ? bare.slice(0, -1) : bare;
};

const wordsIn = (text: string): string[] => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];

/** The capitalised words of a line that do not open a sentence: the names it holds. */
function namesIn(line: string): string[] {
  const names: string[] = [];
  for (const sentence of line.split(/(?<=[.!?])\s+/u)) {
    wordsIn(sentence)
      .slice(1)
      .forEach((word) => {
        if (/^\p{Lu}/u.test(word) && [...word].length > 1) {
          names.push(word);
        }
      });
  }
  return names;
}

/** Words a line may hold that the person need not have said: the frame of an instruction. */
const FRAME_WORDS = new Set([
  "always",
  "never",
  "every",
  "whenever",
  "from",
  "with",
  "when",
  "before",
  "after",
  "them",
  "their",
  "this",
  "that",
  "these",
  "those",
  "things",
  "like",
  "instead",
  "unless",
  "except",
  "only",
  "should",
  "would",
  // the connective the writer gives "for example" ("such as"): no new thing is named by it
  "such",
]);

/** A word as lines are grounded: `stem`, then a final `es`, `ed` or `ing` dropped, so "booking" is found by "book" and "routes" by "route". */
const root = (word: string): string => {
  const bare = stem(word);
  for (const end of ["ing", "es", "ed", "s"]) {
    if (bare.length > end.length + 2 && bare.endsWith(end)) {
      return bare.slice(0, -end.length);
    }
  }
  return bare;
};

/**
 * The line check of an added or replacing line: one line within the entry's size, no "the user", "the person" or `{user}`, every name in it (a capitalised word that does not open a
 * sentence) found in the person's message, the turns around it or the line it replaces, and no word of four letters or more that is in none of those (a closed list of frame words aside).
 */
function lineHolds(line: string, grounds: readonly string[], context: KeepContext): boolean {
  if (oneLine(line) !== line || [...line].length < MIN_INSTRUCTION_POINTS || estimateTokens(line) > MAX_BRIEF_ENTRY_TOKENS || THE_USER.test(line)) {
    return false;
  }
  const held = new Set(wordsIn(groundingForm(grounds.join(" "))).flatMap((word) => [stem(word), root(word)]));
  const found = (word: string): boolean => held.has(stem(word)) || held.has(root(word));
  const syloName = context.syloName?.toLowerCase();
  const names = namesIn(line).filter((word) => word.toLowerCase() !== "sylo" && word.toLowerCase() !== syloName);
  if (!names.every(found)) {
    return false;
  }
  return wordsIn(line)
    .filter((word) => [...word].length >= SHORT_WORD && !FRAME_WORDS.has(word.toLowerCase()))
    .every(found);
}

/**
 * One proposal of the writer, checked in code in this order, each step ending it: the source is the person's own typed or dictated words and the quote is found in them (else nothing); a
 * one-off cue vetoes an add; the writer's `rail` or a rail named in the line answers `rail`; the line check; the line named (`n`) is one held before this message (`rows`). Never writes.
 * `turns` are the chat's earlier messages the writer read: words a line may rest on, never a source.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the checks of one instruction in their fixed order, as keep.ts's own fromSource
export function keepInstruction(
  proposal: InstructionProposal,
  sources: readonly KeepSource[],
  context: KeepContext,
  rows: readonly InstructionRow[],
): InstructionDecision {
  const theirs = sources.filter((each) => each.theirs);
  const quote = oneLine(proposal.quote);
  const wanted = quote === undefined ? "" : groundingForm(quote);
  const source = wanted.length < 4 ? undefined : theirs.find((each) => groundingForm(each.words).includes(wanted));
  if (quote === undefined || source === undefined) {
    return { do: "nothing" };
  }
  // A new line needs a standing cue in the person's own words of this message: a one-off ask ("route this bug to the bugs session") is no rule, whatever the writer or the plan marked.
  if (proposal.kind === "add" && (isOneOff(quote) || !theirs.some((each) => hasStandingCue(each.words)))) {
    return { do: "nothing" };
  }
  const text = proposal.kind === "drop" || proposal.kind === "same" ? undefined : normalisedLine(proposal.text);
  if (isCardOrBankNumber(quote) || (text !== undefined && (isCardOrBankNumber(text) || isCode(quote, text)))) {
    return { do: "nothing" };
  }
  if (proposal.rail || (text !== undefined && namesRail(text))) {
    return { do: "say", receipt: { state: "rail" } };
  }
  const grounds = [...sources.map((each) => each.words), ...(context.around === undefined ? [] : [context.around])];
  if (proposal.kind === "drop" || proposal.kind === "replace" || proposal.kind === "same") {
    if (rows.length === 0) {
      return { do: "say", receipt: { state: proposal.kind === "drop" ? "nothing" : "none" } };
    }
    const named = proposal.n === undefined ? undefined : rows[proposal.n - 1];
    const row = named ?? (rows.length === 1 ? rows[0] : undefined);
    if (row === undefined) {
      return { do: "say", receipt: { state: "which", rows: rows.map((each) => each.text) } };
    }
    if (proposal.kind === "drop") {
      return { do: "drop", row };
    }
    if (proposal.kind === "same" || text === undefined) {
      return { do: "same", row };
    }
    if (!lineHolds(text, [...grounds, row.text], context)) {
      return { do: "say", receipt: { state: "not_changed" } };
    }
    return groundingForm(text) === groundingForm(row.text) ? { do: "same", row } : { do: "replace", row, text };
  }
  if (text === undefined || !lineHolds(text, grounds, context)) {
    return { do: "say", receipt: { state: "not_kept" } };
  }
  const match = instructionMatch(rows, text);
  const row = match === undefined ? undefined : rows.find((each) => each.id === match.id);
  if (row !== undefined && match?.how === "same") {
    return { do: "same", row };
  }
  return row === undefined ? { do: "add", text } : { do: "replace", row, text };
}

/** The words two instruction lines are compared by: lowercase words of four letters or more, and any digit token, with a trailing plural `s` dropped. */
function wordsOfLine(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
  return new Set(
    words.filter((word) => word.length >= 4 || /\p{N}/u.test(word)).map((word) => (word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word)),
  );
}

/**
 * The live line a new instruction is about: `same` when it says the same words, `changes` when it is about the same thing (most of the smaller line's words are in both), so the line is
 * edited in place and never a second line contradicts the first. None when it is about another thing.
 */
export function instructionMatch(
  lines: readonly { readonly id: number; readonly text: string }[],
  text: string,
): { readonly id: number; readonly how: "same" | "changes" } | undefined {
  const wanted = wordsOfLine(text);
  let best: { readonly id: number; readonly how: "same" | "changes"; readonly score: number } | undefined;
  for (const line of lines) {
    const held = wordsOfLine(line.text);
    const shared = [...wanted].filter((word) => held.has(word)).length;
    const smaller = Math.min(wanted.size, held.size);
    if (smaller === 0) {
      continue;
    }
    const same = shared === wanted.size && shared === held.size;
    const score = shared / smaller;
    if ((same || (shared >= 2 && score >= 0.6)) && (best === undefined || score > best.score)) {
      best = { id: line.id, how: same ? "same" : "changes", score };
    }
  }
  return best === undefined ? undefined : { id: best.id, how: best.how };
}
