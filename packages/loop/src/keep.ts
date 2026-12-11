import { claimKey, kinOf, NEGATOR, sameClaim, sameSet } from "@sylo/cli/claim-key";

import { expandNames, type OwnNames, USER_TOKEN, wholeName } from "@sylo/mepedia/names";
import { personNames } from "@sylo/mepedia/person-voice";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { scopeOf } from "./domains.ts";
import { type CheckContext, dedupeAgainst, groundingForm, type KeptFact, type KnownFact, MIN_QUOTE, oneLine, quoteForm, rounded } from "./extract.ts";
import type { ProposedSubject } from "./import-labels.ts";
import { sensitiveBackstop, sensitiveFloor } from "./sensitive.ts";
import { MAX_NOTE_TEXT, type NoteTrait } from "./store.ts";
import { nearKnown, type SweptFact } from "./sweep.ts";

/**
 * The one writer of a fact (`keepFact`). Any writer (the intake's keep, code's own acts, the turn's `sylo note add`, the sweep) proposes words; this is the only thing that makes a `Kept`,
 * which the notes desk requires of an add by a turn, a task or the sweep. The model writes each fact in the third person with `{user}` and it is kept as written: a card number, a topic the person
 * left out and a note's own shape are refused, and the sensitive mark only goes up. Code never writes a fact from the person's own words.
 */

declare const keptBrand: unique symbol;

/** A fact that passed every check, with the message of the person's own words it rests on. Only `keepFact` makes one. */
export interface Kept extends KeptFact {
  readonly [keptBrand]: true;
  /** The message of the person's own words it rests on; absent for a fact of work that has none behind it (an app's task). */
  readonly seq?: number;
  /** An occasion's fact stands beside the others (`--both`), whatever it says of a lasting one. */
  readonly both?: true;
}

// A brand is a type only, so the desk also asks this registry: a value built by hand with the right fields is not one `keepFact` made.
const made = new WeakSet<object>();

/** Whether `value` is a fact `keepFact` kept. */
export function isKept(value: unknown): value is Kept {
  return typeof value === "object" && value !== null && made.has(value);
}

export interface KeepProposal {
  readonly text: string;
  /** The person's exact words it rests on; absent for a model's `note add`, when code picks the sentence of theirs that holds the most of it. */
  readonly quote?: string | undefined;
  readonly about?: readonly ProposedSubject[] | undefined;
  readonly sensitive?: boolean | undefined;
  readonly importance?: number | undefined;
  readonly private?: boolean | undefined;
  /** Lab: the kind of taste and its domain intake's keep gave the fact; kept, as a preference's, only on a fact the person's words ground. */
  readonly trait?: NoteTrait | undefined;
}

/** A message the fact may rest on. `theirs` is true only for words the person typed or dictated, never a paste, a quote, an import or outside content. */
export interface KeepSource {
  readonly seq: number;
  readonly words: string;
  readonly theirs: boolean;
  /** The words are the ask of an item the plan routed `new`, `know`, `steer` or `hold`: a request, which is no fact unless it states a standing rule. */
  readonly asks?: boolean;
}

export interface KeepContext extends CheckContext {
  /** The notes the person has now, for a repeat to be told from a new fact. */
  readonly live: readonly KnownFact[];
  /** Their Sylo's own name, which a fact may write though the person's words do not. */
  readonly syloName?: string;
  /** Names a check of code already grounded in the person's own conversation (the sweep's subjects), which a fact may write though its one quote does not. */
  readonly vouched?: readonly string[];
  /** The person's own words around the quote (the sweep's whole conversation): a name or number written there is as grounded as one in the quote. Absent: the quote alone. */
  readonly around?: string;
  /** The person's day (`YYYY-MM-DD`) on their clock: only with it is the day code writes beside a relative word ("yesterday (7 May)") let through. */
  readonly today?: string;
  /** The live notes nearest the fact in meaning, by cosine, from the memory index. Empty or absent (no vector, past the day's cap, too slow): the word checks alone decide. */
  readonly near?: readonly NearNote[];
  /** The work has no message of the person behind it (an app's task): the fact is kept as written, with no message to rest on. Set it only through `restsOnNoMessage`. */
  readonly noMessage?: true;
}

/**
 * Whether a task's note may be kept with no message to rest on: only work the person is not behind (an app's task). A task the person started whose words did not come through
 * (none heard, or none with a seq) rests on nothing, so its fact is refused: the task's own plan or narration ("I approve the payment") is never a fact.
 */
export function restsOnNoMessage(sources: readonly KeepSource[], personsWork: boolean): boolean {
  return sources.length === 0 && !personsWork;
}

/** A live note and how near its meaning is to a candidate fact. */
export interface NearNote {
  readonly id: number;
  readonly cosine: number;
}

/** The cosine at which two facts with the same anchors say the same thing, and the higher one for facts with no anchor (a vegetarian, an aisle seat), which nothing else pins. */
export const SAME_WITH_ANCHORS = 0.8;
export const SAME_BARE = 0.85;

export type KeepRefusal =
  | "text"
  | "instruction"
  | "quote"
  | "ungrounded"
  | "subject"
  | "left_out"
  | "assistant"
  | "trivia"
  | "no_source"
  | "ungrounded_name"
  | "number"
  | "request"
  | "standing"
  | "voice"
  | "name"
  | "card"
  | "same_thing"
  | "not_fact"
  | "rail";

/** A fact kept, or a fact kept already (`reinforces`: its note gains this source and no row is added), or why not. */
export type KeepResult =
  | {
      readonly kept: Kept;
      readonly reinforces?: number;
      /** What told the repeat: the meaning of the two (`near`) or their words. */
      readonly how?: "near" | "words";
      readonly corrects?: { readonly id: number; readonly text: string };
    }
  | { readonly refused: KeepRefusal };

const DEFAULT_IMPORTANCE = 0.6;
const MAX_QUOTE_POINTS = 200;
const QUOTED = /"[^"\n]*"|“[^”\n]*”/gu;

/** `change` applied to what lies outside quotation marks, the quoted words as they were said. */
function outsideQuotes(text: string, change: (run: string) => string): string {
  let out = "";
  let from = 0;
  for (const match of text.matchAll(QUOTED)) {
    out += change(text.slice(from, match.index)) + match[0];
    from = match.index + match[0].length;
  }
  return out + change(text.slice(from));
}

/** A whole-word expression for the names a fact may say the person by, each read as Mepedia's notes read it (`wholeName`). */
function namesPattern(held: readonly string[], flags: string): RegExp {
  return new RegExp(held.map(wholeName).join("|"), flags);
}

/** The held name, whole-word and outside quotation marks, as the token: the only change code makes to a fact's words (as `tokenizeNames` does). */
export function toToken(text: string, names: OwnNames): string {
  const held = personNames([names.person]);
  return held.length === 0 ? text : outsideQuotes(text, (run) => run.replace(namesPattern(held, "gu"), USER_TOKEN));
}

const SPEAKS_AS_OR_TO =
  /(?<![\p{L}\p{N}'’-])(?:i|i['’](?:m|ve|ll|d)|im|ive|(?:me|my|mine|you|your|yours)(?:self|selves)?)(?![\p{L}\p{N}]|-[\p{L}\p{N}]|\.\p{L})/iu;

/** Whether `text` still speaks as or to the person, or holds their name where the token belongs, outside quotation marks: no stored fact does. */
export function isUnvoiced(text: string, name?: string): boolean {
  const held = personNames([name]);
  const named = held.length === 0 ? undefined : namesPattern(held, "u");
  let unvoiced = false;
  outsideQuotes(text, (run) => {
    unvoiced ||= SPEAKS_AS_OR_TO.test(run) || named?.test(run) === true;
    return run;
  });
  return unvoiced;
}

const SENTENCE_END = /(?<=[.!?])\s+|\s*\n\s*/u;

const sentences = (words: string): string[] =>
  words
    .normalize("NFC")
    .split(SENTENCE_END)
    .map((each) => each.replace(/\s+/gu, " ").trim())
    .filter((each) => each !== "");

const wordsOf = (text: string): string[] =>
  groundingForm(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1);

/** The words a fact rests on (`quote`), and the sentence they stand in (`sentence`), which says how they are meant: a question, an if, an ask. */
interface Picked {
  readonly quote: string;
  readonly sentence: string;
}

/**
 * In the sentence of `source` that holds the most of the fact's words (at least two, or the one it has), the clauses the fact rests on (`ownSpan`) as its quote; undefined when no
 * sentence shares a word. Never the whole sentence for a fact one clause of it holds: another clause's number or code is not this fact's words.
 */
function pickedQuote(text: string, source: string): Picked | undefined {
  const wanted = new Set(wordsOf(text));
  let best: { readonly sentence: string; readonly score: number } | undefined;
  // A statement beside a question rests on its own sentence ("Does coffee bother me? I don't like coffee"), never on the question that shares its word; a question is the quote only when nothing else matches.
  const asked = sentences(source);
  const statements = asked.filter((each) => !each.endsWith("?"));
  for (const sentence of statements.some((each) => wordsOf(each).some((word) => wanted.has(word))) ? statements : asked) {
    const score = wordsOf(sentence).filter((word) => wanted.has(word)).length;
    if (score > 0 && (best === undefined || score > best.score)) {
      best = { sentence, score };
    }
  }
  if (best === undefined) {
    return undefined;
  }
  return { quote: clippedQuote(ownSpan(best.sentence, wanted, cardOrBankNumbersIn(best.sentence))), sentence: clippedQuote(best.sentence) };
}

// A clause ends at a comma or a semicolon and the space after it; a number's own comma ("1,000") has none.
const CLAUSE_END = /[,;]\s+/gu;

interface Clause {
  readonly from: number;
  readonly to: number;
  readonly words: ReadonlySet<string>;
}

/**
 * The run of clauses of `sentence` the fact's words (`wanted`) rest on: the clause holding the most of them, and each clause beside it at least half of whose own words are the fact's
 * (a list's next item, a time after a comma), never one that only shares a word with it. A run too short to be a quote (`MIN_QUOTE`) takes the clause beside it, never one that
 * holds a card, bank or passport number of the sentence (`numbers`): a fact that rests on that clause holds the number, and is refused for it.
 */
function ownSpan(sentence: string, wanted: ReadonlySet<string>, numbers: readonly string[]): string {
  const clauses = clausesOf(sentence);
  const held = (clause: Clause): number => [...clause.words].filter((word) => wanted.has(word)).length;
  const belongs = (clause: Clause | undefined): boolean => clause !== undefined && clause.words.size > 0 && held(clause) * 2 >= clause.words.size;
  const pads = (clause: Clause | undefined): clause is Clause => clause !== undefined && !holdsNumber(sentence.slice(clause.from, clause.to), numbers);
  const top = clauses.reduce((best, clause, at) => (held(clause) > held(clauses[best] as Clause) ? at : best), 0);
  let run = { first: top, last: top };
  const span = (): string => sentence.slice((clauses[run.first] as Clause).from, (clauses[run.last] as Clause).to);
  for (;;) {
    const left = clauses[run.first - 1];
    const right = clauses[run.last + 1];
    const short = Array.from(span()).length < MIN_QUOTE;
    if (belongs(left) || (short && pads(left) && (!pads(right) || held(left) > held(right)))) {
      run = { ...run, first: run.first - 1 };
    } else if (belongs(right) || (short && pads(right))) {
      run = { ...run, last: run.last + 1 };
    } else {
      return span();
    }
  }
}

function clausesOf(sentence: string): Clause[] {
  const clauses: Clause[] = [];
  let from = 0;
  for (const end of [...sentence.matchAll(CLAUSE_END), undefined]) {
    const to = end === undefined ? sentence.length : end.index;
    clauses.push({ from, to, words: new Set(wordsOf(sentence.slice(from, to))) });
    from = end === undefined ? to : end.index + end[0].length;
  }
  return clauses;
}

/**
 * Whether a fact's words or its quote hold a card, bank account or passport number: one they show themselves, or one the person's message labels as such, though the quote is only
 * a clause of it ("Passport number, X1234567, tea"). The number is refused wherever its label stands; a fact beside it that holds none is kept.
 */
function holdsCardOrBankNumber(texts: readonly string[], source: KeepSource | undefined): boolean {
  const numbers = source === undefined ? [] : cardOrBankNumbersIn(source.words);
  return texts.some((words) => isCardOrBankNumber(words) || holdsNumber(words, numbers));
}

function clippedQuote(sentence: string): string {
  const points = Array.from(sentence);
  return points.length > MAX_QUOTE_POINTS
    ? points
        .slice(0, MAX_QUOTE_POINTS)
        .join("")
        .replace(/\s+\S*$/u, "")
    : sentence;
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (const [at, digit] of Array.from(digits).reverse().entries()) {
    const value = Number(digit) * (at % 2 === 1 ? 2 : 1);
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0;
}

/** What stands where a card number was, in everything a model reads (`maskPaymentNumbers`). */
export const CARD_NUMBER_MASK = "[card number]";
/** What stands where a bank account number or an IBAN was. */
export const ACCOUNT_NUMBER_MASK = "[account number]";

// TWO JOBS, TWO READINGS. Refusing a note (`isPaymentNumber`: the keep, a standing instruction, the Wallet line) is broad: anything that may be a card or a bank number, as it always
// was. Masking for a model (`maskPaymentNumbers`) is precise: a real card however it is written and wherever it stands, an IBAN that checks, a number right after a bank's word for
// it; an ordinary number beside the word "account" is left for the model to read. Everything the mask covers counts for the refusal, never the reverse.

/** A stretch of a text that is a payment number: where it starts and ends, and whether it is a card's. */
interface PaymentSpan {
  readonly from: number;
  readonly to: number;
  readonly card: boolean;
}

/** `text` as the mask reads it, and for each unit of the reading the stretch of `text` it came from, so a mark lands where the number stood. */
interface Reading {
  readonly read: string;
  readonly from: readonly number[];
  readonly to: readonly number[];
}

const DECIMAL = /^\p{Nd}$/u;
const FORMAT = /^\p{Cf}$/u;

/** The digit a decimal digit of any script stands for: Unicode keeps each script's ten in a row from its zero, and rows that touch (the mathematical digits) each start at a zero. */
function digitOf(point: string): string {
  const code = point.codePointAt(0) ?? 0;
  let zero = code;
  while (zero > 0 && code - zero < 60 && DECIMAL.test(String.fromCodePoint(zero - 1))) {
    zero -= 1;
  }
  return String((code - zero) % 10);
}

function writtenOf(point: string): string {
  if (point.length === 1 && point < "\u0080") {
    return point;
  }
  if (FORMAT.test(point)) {
    return "";
  }
  return DECIMAL.test(point) ? digitOf(point) : point.normalize("NFKC");
}

/**
 * The reading: a character at a time, a digit of any script as its ASCII digit, a format character (a zero-width space or joiner, a soft hyphen, a direction mark) left out, and
 * anything else as NFKC writes it (a full-width letter as the letter).
 */
function readingOf(text: string): Reading {
  const from: number[] = [];
  const to: number[] = [];
  let read = "";
  let at = 0;
  for (const point of text) {
    const end = at + point.length;
    const written = writtenOf(point);
    for (let unit = 0; unit < written.length; unit += 1) {
      from.push(at);
      to.push(end);
    }
    read += written;
    at = end;
  }
  return { read, from, to };
}

/**
 * How each card network's numbers open and how long they are: Visa; Mastercard (51 to 55 and the 2-series); American Express; Diners; and, at 16 to 19 digits, Discover, UnionPay,
 * JCB (3528 to 3589) and Maestro and its kin (50, 56 to 59, 6). The list is the mask's own: wider than `isCardNumber` of the details, which decides another thing. A number that opens
 * or measures otherwise is no card to the mask, whatever its check digit (a 15-digit number that opens 35, as a phone's IMEI may, is none).
 */
function opensAsCard(digits: string): boolean {
  const size = digits.length;
  const two = Number(digits.slice(0, 2));
  if (digits.startsWith("4")) {
    return size === 13 || size === 16 || size === 19;
  }
  if ((two >= 51 && two <= 55) || (two >= 22 && two <= 27)) {
    return size === 16;
  }
  if (two === 34 || two === 37) {
    return size === 15;
  }
  if (two === 30 || two === 36 || two === 38) {
    return size === 14 || size === 16 || size === 19;
  }
  const four = Number(digits.slice(0, 4));
  return size >= 16 && size <= 19 && (two === 50 || (two >= 56 && two <= 69) || (four >= 3528 && four <= 3589));
}
/** A card written with nothing between it and the digits beside it ("41111111111111110327") is looked for at the two lengths nearly every card has. */
const GLUED_LENGTHS: readonly number[] = [16, 15];
/** How many digits may stand glued before a card (a number typed into it) and after it (its expiry and its code). */
const GLUED_BEFORE = 5;
const GLUED_AFTER = 8;

function luhnOf(digits: string): boolean {
  let sum = 0;
  const last = digits.length - 1;
  for (let at = last; at >= 0; at -= 1) {
    const value = (digits.charCodeAt(at) - 48) * ((last - at) % 2 === 1 ? 2 : 1);
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0;
}

const isCardDigits = (digits: string): boolean => opensAsCard(digits) && luhnOf(digits);

const DIGIT_GROUP = /\d+/gu;

/** What may stand between two groups of a number to `holdsCardDigits`: any few marks or blanks, no letter. */
const ANY_GAP = /^[^\p{L}\p{N}]{1,3}$/u;

/**
 * Whether neighbouring groups of digits in `text` make a card's number whatever marks stand between them, a date's, a time's and an amount's among them, of two kinds at
 * most (a day and its time hold three: "30/11/2026 14:30:05"). Broader than the mask, which must leave an ordinary number for the model: only for a reading where a doubt costs a line.
 */
export function holdsCardDigits(text: string): boolean {
  const { read } = readingOf(text);
  const groups = Array.from(read.matchAll(DIGIT_GROUP), (found) => ({ digits: found[0], from: found.index, to: found.index + found[0].length }));
  return groups.some((first, at) => {
    let digits = first.digits;
    let to = first.to;
    const gaps = new Set<string>();
    for (const next of groups.slice(at + 1, at + 19)) {
      const gap = read.slice(to, next.from);
      gaps.add(gap);
      if (!ANY_GAP.test(gap) || gaps.size > 2 || digits.length + next.digits.length > 19) {
        return false;
      }
      digits += next.digits;
      to = next.to;
      if (isCardDigits(digits)) {
        return true;
      }
    }
    return false;
  });
}

const BLANKS = /^[ \t]+$/u;
const SPACES = /^\s{1,3}$/u;
const MARKED_GAP = /^[ \t]{0,3}([.\p{Pd}−_:]{1,2}|\)\(|\]\[)[ \t]{0,3}$/u;
/** No gap between a card's groups is longer than this, but a run of spaces or tabs, which may be any length. */
const GAP_MOST = 8;

/**
 * The kind of gap `gap` is between two groups of a card, or nothing when no card is written so: any run of spaces or tabs, up to three other white-space characters (a line
 * break, a no-break or thin space), or one or two dots, dashes, underscores or colons (or `)(`) with a few spaces around them. A card's gaps are all of one kind. A dot right after
 * a group and then a space, a comma and a slash are how a list, a sentence, a date or two phone numbers are written, never a card.
 */
function gapKind(gap: string): string | undefined {
  if (BLANKS.test(gap) || SPACES.test(gap)) {
    return " ";
  }
  const marked = gap.length > GAP_MOST || /^\.\s/u.test(gap) ? null : MARKED_GAP.exec(gap);
  return marked?.[1]?.replace(/[\p{Pd}−]/gu, "-");
}

interface Stretch {
  readonly from: number;
  readonly to: number;
}

/**
 * The cards among groups written apart, that start at the group `first`: at most five groups of two to seven digits, the first of them four or more as a card is printed
 * (4-4-4-4, 4-6-5, 4-4-4-4-3), or thirteen to nineteen single digits, with one kind of gap throughout. Every stretch that is a card is answered, not the first or the longest alone.
 */
function spacedCards(read: string, groups: readonly Stretch[], kinds: readonly (string | undefined)[], first: number): Stretch[] {
  const start = groups[first] as Stretch;
  const single = start.to - start.from === 1;
  const found: Stretch[] = [];
  if (!single && start.to - start.from < 4) {
    return found;
  }
  const kind = kinds[first + 1];
  let digits = "";
  for (let last = first; last < Math.min(groups.length, first + (single ? 19 : 5)); last += 1) {
    const group = groups[last] as Stretch;
    if (!(groupFits(group.to - group.from, single) && (last === first || (kind !== undefined && kinds[last] === kind)))) {
      break;
    }
    digits += read.slice(group.from, group.to);
    if (last > first && digits.length >= 13 && digits.length <= 19 && isCardDigits(digits)) {
      found.push({ from: start.from, to: group.to });
    }
  }
  return found;
}

/** Whether a group of `size` digits is one of a card's: a single digit among single digits, or two to seven among groups. */
const groupFits = (size: number, single: boolean): boolean => (single ? size === 1 : size >= 2 && size <= 7);

/**
 * The card one group of digits holds: the group itself, or a card glued to the digits beside it, at the group's start (the whole group goes: what follows a card with nothing
 * between is its expiry and code) or at its end (the digits before it stay).
 */
function gluedCards(read: string, group: Stretch): Stretch[] {
  const size = group.to - group.from;
  if (size >= 13 && size <= 19 && isCardDigits(read.slice(group.from, group.to))) {
    return [group];
  }
  const found: Stretch[] = [];
  for (const length of GLUED_LENGTHS) {
    if (size > length && size - length <= GLUED_AFTER && isCardDigits(read.slice(group.from, group.from + length))) {
      found.push(group);
    }
    if (size > length && size - length <= GLUED_BEFORE && isCardDigits(read.slice(group.to - length, group.to))) {
      found.push({ from: group.to - length, to: group.to });
    }
  }
  return found;
}

/** Right after a card: its expiry (MM/YY) and its code (three or four digits), with or without their names, in either order. They go with the number. */
const CARD_TAIL =
  /^(?:[\s,;]{1,3}(?:(?:exp(?:iry|ires|\.)?|valid thru|cvc2?|cvv2?|cv2|cid|security code)[\s:.#]{0,2})?(?:(?:0[1-9]|1[0-2])[ ]?[/-][ ]?(?:20\d{2}|\d{2})|\d{3,4})(?![\d.,]\d)){1,2}/iu;

/** The longest an expiry and a code with their names run after a card, in characters. */
const CARD_TAIL_MOST = 64;

/**
 * The cards written in `read`. Every stretch that is a card counts, from every group of digits, and stretches that overlap are one: a number written before a card can make a
 * second card with the card's first groups ("2204 4242-4242-4242-4242"), and masking that one alone would leave the real card's last digits beside the mark. The work is bounded
 * by the groups: each opens at most nineteen stretches.
 */
function cardSpans(read: string): PaymentSpan[] {
  const groups: Stretch[] = [...read.matchAll(DIGIT_GROUP)].map((found) => ({ from: found.index, to: found.index + found[0].length }));
  const kinds = groups.map((group, at) => (at === 0 ? undefined : gapKind(read.slice((groups[at - 1] as Stretch).to, group.from))));
  const cards: { from: number; to: number }[] = [];
  for (const [first, group] of groups.entries()) {
    for (const card of [...gluedCards(read, group), ...spacedCards(read, groups, kinds, first)]) {
      const last = cards.at(-1);
      if (last !== undefined && card.from < last.to) {
        last.to = Math.max(last.to, card.to);
      } else {
        cards.push({ ...card });
      }
    }
  }
  // The expiry and the code go with their card, up to where the next card starts.
  return cards.map((card, at) => {
    const after = read.slice(card.to, Math.min(cards.at(at + 1)?.from ?? read.length, card.to + CARD_TAIL_MOST));
    const [tail = ""] = after.match(CARD_TAIL) ?? [];
    return { from: card.from, to: card.to + tail.length, card: true };
  });
}

const IBAN_OPENS = /(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}/gu;
const IBAN_CUE = /\biban(?:\s+(?:number|no\.?))?[\s:=#-]{0,3}(?:is[\s:]{1,2})?$/iu;

function ibanChecks(written: string): boolean {
  const moved = `${written.slice(4)}${written.slice(0, 4)}`.toUpperCase();
  let rest = 0;
  for (const char of moved) {
    const value = char >= "A" ? char.charCodeAt(0) - 55 : Number(char);
    rest = (value > 9 ? rest * 100 + value : rest * 10 + value) % 97;
  }
  return rest === 1;
}

/**
 * The IBANs written in `read`: two letters and two digits, then letters and digits in groups with single spaces, 15 to 34 characters in all, whose check digits are right (mod 97),
 * with or without the word "iban"; and right after the word "iban" one that is shaped as an IBAN though its check fails (a typo is still their account).
 */
function ibanSpans(read: string): PaymentSpan[] {
  const spans: PaymentSpan[] = [];
  for (const opens of read.matchAll(IBAN_OPENS)) {
    if (opens.index < (spans.at(-1)?.to ?? 0)) {
      continue;
    }
    const sized = ibanStops(read, opens.index).filter((stop) => stop.written.length >= 15 && stop.written.length <= 34);
    const cued = IBAN_CUE.test(read.slice(Math.max(0, opens.index - 24), opens.index));
    const whole = sized.findLast((stop) => ibanChecks(stop.written)) ?? (cued ? sized.at(-1) : undefined);
    if (whole !== undefined) {
      spans.push({ from: opens.index, to: whole.to, card: false });
    }
  }
  return spans;
}

const isDigit = (code: number): boolean => code >= 48 && code <= 57;
const isUpper = (code: number): boolean => code >= 65 && code <= 90;
const isLower = (code: number): boolean => code >= 97 && code <= 122;

/**
 * Where an IBAN that opens at `from` may stop: the end of each of its groups, with what is written up to there. Its letters keep the case of its country and come four at most
 * to a group, so the words after it are not taken for it.
 */
function ibanStops(read: string, from: number): { readonly to: number; readonly written: string }[] {
  const lower = isLower(read.charCodeAt(from));
  const stops: { readonly to: number; readonly written: string }[] = [];
  let written = "";
  let at = from;
  while (written.length <= 34) {
    let end = at;
    let letters = true;
    for (let code = read.charCodeAt(end); isDigit(code) || isUpper(code) || isLower(code); code = read.charCodeAt(end)) {
      letters &&= !isDigit(code) && isLower(code) === lower;
      end += 1;
      if (end - at > 34) {
        break;
      }
    }
    const group = read.slice(at, end);
    const allLetters = !/\d/u.test(group);
    // (a group of letters longer than four, or in the other case than the country's, is a word after the IBAN)
    if (group === "" || (stops.length > 0 && allLetters && (group.length > 4 || !letters))) {
      break;
    }
    written += group;
    at = end;
    stops.push({ to: at, written });
    if (read[at] !== " ") {
      break;
    }
    at += 1;
  }
  return stops;
}

/**
 * A bank's own word for a number, then at most "is" or a colon, then the number: six digits or more, with single spaces or hyphens ("account number 1234-5678-9012", "sort code
 * 12-34-56", "BSB 062-000", "routing number 021000021"). The word "account" alone is no cue: "the account manager on 0412345678" and "take into account that 1234567 people voted"
 * are ordinary numbers a model may read.
 */
const BANK_CUED =
  /\b(?:(?:account|acct|a\/c|routing|aba)\s*(?:number|num|no\.?|nr\.?|#)|acct\.?|sort\s*code|bsb)[\s:=#-]{0,3}(?:is[\s:]{1,2})?([A-Za-z]{0,2}\d(?:[ -]?\d){5,33})(?!\d)/giu;

function bankSpans(read: string): PaymentSpan[] {
  return [...read.matchAll(BANK_CUED)].map((found) => {
    const to = found.index + found[0].length;
    return { from: to - (found[1]?.length ?? 0), to, card: false };
  });
}

/** What the mask covers of `text`, in `text`'s own places, in order and never overlapping. */
function maskSpans(text: string): PaymentSpan[] {
  if (!/\p{N}/u.test(text)) {
    return [];
  }
  const { read, from, to } = readingOf(text);
  const found = [...cardSpans(read), ...ibanSpans(read), ...bankSpans(read)].sort((a, b) => a.from - b.from);
  const spans: PaymentSpan[] = [];
  for (const span of found) {
    const last = spans.at(-1);
    const placed = { from: from[span.from] ?? 0, to: to[span.to - 1] ?? text.length, card: span.card };
    if (last !== undefined && placed.from < last.to) {
      spans[spans.length - 1] = { from: last.from, to: Math.max(last.to, placed.to), card: last.card || placed.card };
    } else {
      spans.push(placed);
    }
  }
  return spans;
}

const CARD_RUN = /\d(?:[ -]?\d){12,18}/gu;

/**
 * A card or bank account number, however written, or the mark one was replaced by (`maskPaymentNumbers`): it lives in the Wallet and on the device, never in a note. Broad on
 * purpose (any run of 13 to 19 digits that passes the Luhn check, a number in a sentence that says "account"): a note refused in doubt costs a sentence, and whatever the mask
 * covers is one too.
 */
export function isPaymentNumber(words: string): boolean {
  return paymentNumbersIn(words).length > 0;
}

const IBAN_SHAPE = /\b[A-Za-z]{2}\d{2}(?:[ ]?[A-Za-z0-9]{4}){2,7}(?:[ ]?[A-Za-z0-9]{1,4})?\b/gu;
/** A day written 4-2-2 or 2-2-4 with one kind of dash or dot, its year 19xx or 20xx, its month 1 to 12 and its day 1 to 31, either way round. */
const LABELLED_DAY = String.raw`(?:(?:19|20)\d{2}(?<a>[.\-])(?:0?[1-9]|1[0-2])\k<a>(?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])(?<b>[.\-])(?:0?[1-9]|1[0-2])\k<b>(?:19|20)\d{2}|(?:0?[1-9]|1[0-2])(?<c>[.\-])(?:0?[1-9]|[12]\d|3[01])\k<c>(?:19|20)\d{2})(?![.\-]?\d)`;
/**
 * A number as it is written after its label: six digits or more, whole or in groups joined by any mix of single marks (a dash, a dot, or one or two spaces, no-break spaces or
 * tabs: "1234 5678", "12-34 56 78", "12.345.678"), with up to two letters before it ("X1234567", "X-1234567"). It never starts inside another number, and a day is a date, not
 * the number (`LABELLED_DAY`: "expires 2031-04-30"; "1234-56-78" is a number).
 */
const LABELLED_NUMBER = String.raw`(?<!\d[.\-]?)\b((?:[A-Za-z]{1,2}-?)?(?!${LABELLED_DAY})\d(?:(?:[.\-]|[ \u00A0\t]{1,2})?\d){5,})\b`;
/** Between a label and its number, after the words of its sentence: one short token ended by a dot or a hash ("No. ", "nr.", "#"), as a number's label is abbreviated. */
const LABEL_CONNECTOR = String.raw`(?:(?<!\p{L})\p{L}{1,3}[.#][ \t:#=\-]{0,3})?`;
/**
 * What may stand between a label and its number: up to 30 characters of its sentence, wherever a comma puts it, but never another word's possessive followed by the word it
 * owns ("account manager's number"): the number is then that owner's. A possessive written right before the number is "is" ("my account number's 12345678").
 */
const LABEL_GAP = String.raw`(?:(?!\p{L}['’]s[ \t]+\p{L}+\b)[^.!?\n]){0,30}?`;

/** A label written short, its first three letters or more ("acc", "accou"), as the regular expression for it. */
const shortened = (label: string): string => `${label.slice(0, 3)}${Array.from(label.slice(3)).reduceRight((rest, letter) => `(?:${letter}${rest})?`, "")}`;

/**
 * A number written after a label for it, in the same sentence: the label says what the number is. A one-word label may be shortened to its first three letters or more only
 * before an abbreviated word for the number ("acc no. 1234 5678", "pass no. 12345678"), so a word that only begins as a label is none on its own ("bus pass 12345678", "bus
 * pass #123456", "gym pass: 12345678"). The labels are a pattern of alternatives, so the word-gate guard reads them.
 */
function labelled(labels: RegExp): RegExp {
  const short = labels.source
    .split("|")
    .filter((each) => !each.includes(" "))
    .map(shortened);
  const said = String.raw`\b(?:${labels.source})\b|\b(?:${short.join("|")})\b(?=\.?[ \t]*\p{L}{1,3}[.#])`;
  return new RegExp(`(?:${said})${LABEL_GAP}${LABEL_CONNECTOR}${LABELLED_NUMBER}`, "giu");
}

const BANK_LABELLED = labelled(/account|routing|sort code|iban/u);
const PASSPORT_LABELLED = labelled(/passport/u);

// The card and bank numbers `isPaymentNumber` reads in `words`, as written there (NFKC), and the marks a masked one was replaced by.
function paymentNumbersIn(words: string): string[] {
  const text = words.normalize("NFKC");
  const found = [CARD_NUMBER_MASK, ACCOUNT_NUMBER_MASK].filter((mark) => words.includes(mark));
  found.push(...(text.match(CARD_RUN) ?? []).filter((run) => luhn(run.replace(/\D/gu, ""))));
  if (/\biban\b/iu.test(text)) {
    found.push(...(text.match(IBAN_SHAPE) ?? []));
  }
  found.push(...[...text.matchAll(BANK_LABELLED)].map((match) => match[1] ?? match[0]));
  found.push(...maskSpans(words).map((span) => words.slice(span.from, span.to).normalize("NFKC")));
  return found;
}

/**
 * `text` as a model may read it: every card number (with the expiry and code written right after it), every IBAN and every number that follows a bank's word for it is replaced by
 * a fixed mark (`CARD_NUMBER_MASK`, `ACCOUNT_NUMBER_MASK`) where it stands, and nothing else changes, so a text that holds none comes back as it is, and a masked text comes back
 * as it is. A card is a number that opens and measures as a card network's do and passes the Luhn check (`opensAsCard`), written in any script's digits, whole, or in groups as a
 * card is printed with one kind of gap between them (spaces, a line break, a dot, a dash, an underscore, a colon), or glued to the digits beside it, with zero-width characters
 * anywhere. Every stretch that is a card is covered, so no digit of one is left beside the mark. A comma, a slash and a dot followed by a space are a list's, a date's and a
 * sentence's, never a card's gap. The marks are payment numbers to `isPaymentNumber`, so the Wallet line and the refusal to note one work on the masked words. A locker code, a
 * PIN, a phone number or a list of numbers is none and stays (`isCode`). A number that is shaped and checks as a card is one here whatever it is called: an order number or a
 * phone's IMEI that opens and measures as a card does is masked, a known false positive.
 * The message a store keeps and a device shows is never passed through this: only what is read for a model is (`withoutPaymentNumbers`).
 *
 * Not read here: a card said as words ("four two four two"), one split over two messages, what a picture or a file shows, a pasted import, and speech before it is written down.
 *
 * Shapes left unmasked: a card typed in pairs or threes ("42 42 42 ...", "424 242 ..."), in big groups (8-8, 6-10, 4-12), a 13-digit Visa grouped 4-4-4-1, the separators "•", "·",
 * "*" and "|", a hyphen followed by a line break, commas, slashes or separators of more than one kind. Digits glued to the first or last group of a spaced card ("4111 1111 1111
 * 1111123") leave it unread, and rarely a stretch that happens to check masks part of it. An expiry or a code after a separator that is no space ("...-1111-123") stays where it is;
 * no digit of the card shows.
 *
 * What it costs: a row of four-digit numbers is read as holding a card more often than before this masking existed (about 9% of rows of five groups written with spaces, 13% of six,
 * 20% of eight; a random 16-digit id about 4%). That is the price of finding a card written after another number, and in lab each such row is also a card turn and a refused note.
 */
export function maskPaymentNumbers(text: string): string {
  const spans = maskSpans(text);
  if (spans.length === 0) {
    return text;
  }
  let masked = "";
  let done = 0;
  for (const span of spans) {
    masked += `${text.slice(done, span.from)}${span.card ? CARD_NUMBER_MASK : ACCOUNT_NUMBER_MASK}`;
    done = span.to;
  }
  return `${masked}${text.slice(done)}`;
}

/** A card, bank account or passport number, however written: none of them is kept in a note. */
export function isCardOrBankNumber(words: string): boolean {
  return cardOrBankNumbersIn(words).length > 0;
}

/** The card, bank account and passport numbers `isCardOrBankNumber` reads in `words`, as written there: what no note's words or quote may hold. */
export function cardOrBankNumbersIn(words: string): string[] {
  return [...paymentNumbersIn(words), ...[...words.normalize("NFKC").matchAll(PASSPORT_LABELLED)].map((match) => match[1] ?? match[0])];
}

/**
 * Whether `words` hold one of `numbers` (`cardOrBankNumbersIn` of the message they were cut from): a number whose label stayed in another clause is still that number. With six
 * digits or more it is found with any gaps between them, refused in doubt as `isPaymentNumber` is.
 */
function holdsNumber(words: string, numbers: readonly string[]): boolean {
  const text = words.normalize("NFKC");
  const digits = text.replace(/\D/gu, "");
  return numbers.some((number) => {
    const own = number.replace(/\D/gu, "");
    return text.toLowerCase().includes(number.toLowerCase()) || (own.length >= 6 && digits.includes(own));
  });
}

// A locker, door, gate or wifi code (a word for one and a token with a digit) is kept for the person, and sensitive.
export const isCode = (...texts: readonly string[]): boolean =>
  texts.some((words) => /\b(?:code|pin|passcode|passphrase|password|combination)\b/iu.test(words) && /\p{N}/u.test(words));

/**
 * The one writer of a fact: the source is the person's own words and the fact is kept as the model wrote it. A stored note's shape holds (one line, the store's size, a quote that is one line
 * of theirs), a card, bank or passport number never enters, a topic the person left out is refused, sensitivity only goes up, and a repeat of a live note is a source for it, never a second row.
 * It never edits, replaces or removes a note.
 */
export function keepFact(proposed: KeepProposal, sources: readonly KeepSource[], context: KeepContext): KeepResult {
  const asked = { ...proposed, text: withoutNoteLead(proposed.text) };
  const names = { person: context.personName };
  const theirs = context.lookedUpAsked === true ? lookedUpSources(sources, asked.text) : sources.filter((each) => each.theirs);
  if (theirs.length === 0 && context.noMessage === true) {
    return fromSource({ ...asked, text: toToken(asked.text, names) }, undefined, undefined, context);
  }
  let refused: KeepRefusal = theirs.length === 0 || asked.quote === undefined ? "no_source" : "ungrounded";
  for (const source of theirs) {
    const picked = pickedQuote(asked.text, source.words)?.quote ?? sentences(source.words)[0];
    const quote = asked.quote ?? (picked === undefined ? undefined : apartFromNumbers(picked, source.words, asked.text));
    if (quote === undefined) {
      continue;
    }
    const tried = fromSource({ ...asked, text: toToken(asked.text, names) }, quote, source, context);
    if ("kept" in tried || tried.refused === "card" || tried.refused === "same_thing" || tried.refused === "left_out") {
      return tried;
    }
    refused = tried.refused;
  }
  return { refused };
}

/**
 * Lab: the person asked for a note and the work looked the fact up (the host's structured reading of the ask and of outside content in view). Their own message is then the
 * authority for the note, and the fact's words stand beside it as what it rests on: every other check (card, rail, voice, request, left-out, name) still holds.
 */
function lookedUpSources(sources: readonly KeepSource[], text: string): KeepSource[] {
  const ask = sources.filter((each) => each.theirs).at(-1);
  return ask === undefined ? [] : [{ ...ask, words: `${text} ${ask.words}` }];
}

// The words that ask for a note are not part of the fact ("Make a note: my locker is B2", "Note that the pool closes at nine").
const NOTE_LEAD = /^(?:please\s+)?(?:(?:make|add|take|write|save)\s+(?:a\s+)?note(?:\s+(?:of|that))?\s*[:,-]?\s*|note(?:\s+that|\s*:)\s*)/iu;

/** `text` without a lead that only asks for a note; unchanged when nothing would be left of it. */
export function withoutNoteLead(text: string): string {
  const rest = text.replace(NOTE_LEAD, "").trim();
  return rest === "" || rest === text.trim() ? text : `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
}

/** The sentence of the person's words the fact rests on: the model's quote when theirs hold it, else the one that shares the most with the fact, else their first. */
function citedQuote(text: string, quote: string, source: KeepSource, context: KeepContext): string | undefined {
  const held = quoteForm(quote, context.gluedCodes === true);
  const rests = held !== undefined && groundingForm(source.words).includes(held.wanted) ? held.quote : undefined;
  const lead = clippedQuote(sentences(source.words)[0] ?? source.words);
  return quoteForm(rests ?? apartFromNumbers(pickedQuote(text, source.words)?.quote ?? lead, source.words, text), context.gluedCodes === true)?.quote;
}

/**
 * The quote code picked, without a card, bank or passport number of the message: the stretch of it beside the number that holds most of the fact's words. A fact beside a card in one
 * sentence ("my locker code is 0000 and my card is 4242...") rests on its own stretch, so the number never reaches the note, its quote or a log, and the rest is kept. A quote that
 * holds no number comes back as it is, and one whose number cannot be cut out stays whole and is refused.
 */
function apartFromNumbers(quote: string, words: string, text: string): string {
  const numbers = cardOrBankNumbersIn(words).filter((number) => number !== "");
  // A fact that holds the number itself is refused for it, whatever its quote.
  if ((!isCardOrBankNumber(quote) && !holdsNumber(quote, numbers)) || isCardOrBankNumber(text) || holdsNumber(text, numbers)) {
    return quote;
  }
  const wanted = new Set(wordsOf(text));
  let pieces = [quote];
  for (const number of numbers) {
    pieces = pieces.flatMap((piece) => piece.split(new RegExp(escaped(number), "iu")));
  }
  const best = pieces
    .map((piece) => piece.replace(/^[\s,;:.-]+|[\s,;:.-]+$/gu, ""))
    .filter((piece) => piece !== "" && !isCardOrBankNumber(piece) && !holdsNumber(piece, numbers))
    .reduce<{ readonly piece: string; readonly score: number } | undefined>((top, piece) => {
      const score = wordsOf(piece).filter((word) => wanted.has(word)).length;
      return top === undefined || score > top.score ? { piece, score } : top;
    }, undefined);
  return best === undefined || best.score === 0 ? quote : best.piece;
}

/**
 * The fact as the model wrote it, kept. What still holds is a stored note's own shape (one line, the store's size, a quote that is one line of
 * the person's words), a card or bank number, a topic the person left out, and the sensitive mark, which only goes up. A changed value the notes cannot swap in place is written, never held.
 */
function fromSource(proposal: KeepProposal, quote: string | undefined, source: KeepSource | undefined, context: KeepContext): KeepResult {
  const text = oneLine(proposal.text);
  if (text === undefined || Array.from(text).length > MAX_NOTE_TEXT) {
    return { refused: "text" };
  }
  const cited = source === undefined || quote === undefined ? text : citedQuote(text, quote, source, context);
  if (cited === undefined) {
    return { refused: "quote" };
  }
  if (holdsCardOrBankNumber([cited, text], source)) {
    return { refused: "card" };
  }
  if (context.leaveOut.length > 0 && leftOutBy(context.leaveOut, [text, cited])) {
    return { refused: "left_out" };
  }
  const sensitive =
    proposal.sensitive === true ||
    proposal.private === true ||
    [text, cited].some((words) => sensitiveBackstop(words)) ||
    sensitiveFloor(text) ||
    isCode(text, cited);
  const fact = Object.freeze({
    text: ownForm(text),
    about: [],
    sensitive,
    importance: rounded(proposal.importance ?? DEFAULT_IMPORTANCE),
    confidence: 1,
    ...(proposal.trait === undefined ? {} : { claim: "preference" as const, trait: proposal.trait }),
    quote: cited,
    ...(source === undefined ? {} : { seq: source.seq }),
    ...(scopeOf({ text: cited }).kind === "occasion" ? { both: true as const } : {}),
  }) as unknown as Kept;
  made.add(fact);
  return repeatOrCorrection(fact, source?.words ?? "", context);
}

function repeatOrCorrection(fact: Kept, words: string, context: KeepContext): KeepResult {
  // A relation that ended is a change to the note that held it, never a repeat of it by meaning ("ex-boyfriend Jonas" is near "boyfriend Jonas").
  const ended = namesOther(fact.quote, ownerOf(context)) ? undefined : endedRelation(fact, words, context);
  if (ended !== undefined) {
    return { kept: fact, corrects: ended };
  }
  const repeat = repeatOf(fact, context);
  if (repeat !== undefined) {
    return repeat;
  }
  // The person's words give the thing to someone else ("Tom's locker is now B12"): the person's own note of it is not that fact.
  const corrects = namesOther(fact.quote, ownerOf(context)) ? undefined : changedNote(fact, words, context);
  // One value per thing: a thing the person already holds with another value that cannot be swapped in place is never kept as a second note; the person is asked and nothing is written.
  if (corrects === "same_thing") {
    return { kept: fact };
  }
  return corrects === undefined ? { kept: fact } : { kept: fact, corrects };
}

/** A partner's word in a note: what a relation that ended takes "ex-" before. */
const PARTNER_WORD = /\b(?:boyfriend|girlfriend|partner|husband|wife|fianc[ée]e?|spouse)\b/iu;
/** Words that say the person's relationship ended: "we broke up", "split up", "divorced", "he's not my boyfriend anymore", "no longer together". */
const RELATION_ENDED =
  /\b(?:broke\s+up|break\s*up|split\s+up|(?:got\s+)?divorced|separated|not\s+(?:my\s+)?(?:boyfriend|girlfriend|partner|husband|wife|fianc[ée]e?)\s+any\s?more|no\s+longer\s+(?:my\s+)?(?:boyfriend|girlfriend|partner|husband|wife|fianc[ée]e?|together)|not\s+together\s+any\s?more|(?:we|we['’]re|we\s+are)\s+not\s+together)\b/iu;
const NOT_A_NAME = new Set(["The", "Their", "They", "He", "She", "His", "Her", "I", "We", "My", "Our", "Ex"]);

/**
 * A relation the person's own words say ended ("Jonas and I broke up, he's not my boyfriend anymore"): the one live note of theirs that names that person
 * with a partner's word ("Alex's boyfriend is Jonas") is put right in place, the word made "ex-" ("Alex's ex-boyfriend is Jonas"). What else the notes say of
 * them stays (he still loves jazz). None unless exactly one such note names a name the fact or their words hold. The local bench (2026-11-23) kept the
 * boyfriend note as it was, and the next gift ideas were for him.
 */
function endedRelation(fact: Kept, words: string, context: KeepContext): { readonly id: number; readonly text: string } | undefined {
  if (!RELATION_ENDED.test(words) && !RELATION_ENDED.test(fact.text)) {
    return undefined;
  }
  const names = new Set(
    [...`${fact.text} ${words}`.matchAll(/\b\p{Lu}[\p{L}'’-]+/gu)]
      .map((match) => match[0].replace(/['’]s$/u, ""))
      .filter((name) => !NOT_A_NAME.has(name) && name !== context.personName),
  );
  const held = context.live.filter(
    (note) =>
      note.starter !== true &&
      PARTNER_WORD.test(note.text) &&
      !/\bex-?\s?(?:boyfriend|girlfriend|partner|husband|wife|fianc|spouse)/iu.test(note.text) &&
      [...names].some((name) => new RegExp(`(?<![\\p{L}])${escaped(name)}(?![\\p{L}])`, "u").test(note.text)),
  );
  const [only] = held;
  return held.length === 1 && only !== undefined ? { id: only.id, text: only.text.replace(PARTNER_WORD, (word) => `ex-${word.toLowerCase()}`) } : undefined;
}

/** The words of a thing's name, lower-cased, with the owner and articles left off: "my gym locker" and "Mira's gym locker" are both "gym locker". */
function thingWords(phrase: string, possessor: boolean): string[] {
  const words: string[] = phrase.toLowerCase().match(/[\p{L}\p{N}'’{}]+/gu) ?? [];
  // A note's owner with no name held reads "the person's": that is the owner too, not a word of the thing.
  const [first, second] = words;
  const theirs = possessor && first === "the" && second !== undefined && /^person['’]s$/u.test(second);
  const owned = first !== undefined && (/^(?:my|our|his|her|their)$/u.test(first) || (possessor && /['’]s$/u.test(first)));
  const skip = theirs ? 2 : Number(owned);
  return words.slice(skip).filter((word) => !/^(?:the|a|an)$/u.test(word));
}

/** What a note is the value of: the words before its last "is" or "are", past its owner. */
function subjectOf(text: string): string[] {
  const ends = [...text.matchAll(/\s(?:is|are)\s/giu)].at(-1);
  const words = ends === undefined ? [] : thingWords(text.slice(0, ends.index), true);
  // "sister's name is Rita" and "sister is Rita" are the value of one thing: a relation's name is the relation.
  const [last, before] = [words.at(-1), words.at(-2)];
  return last === "name" && before !== undefined ? [...words.slice(0, -2), before.replace(/['\u2019]s$/u, "")] : words;
}

/** What a person says when they put right what they said: a lead word, or a word that says the old value no longer holds. A closed list; the words are never a model's. */
const CHANGE_LEAD = /^\s*(?:actually|no|sorry|oops|wait)\b/iu;
export const CHANGE_WORD = /\b(?:now|anymore|any more|instead|back to|changed|moved|switched)\b/iu;

/** The cue words that open a correction or a take-back ("no, wait, actually"), which a message's own verb follows. */
const LEADS = /^\s*(?:(?:actually|no|sorry|oops|wait|oh)\b[\s,.!:-]*)+/iu;
const _withoutLeads = (words: string): string => words.replace(LEADS, "").trim();
/** A relation: two of them are two people ("my sister is Rita" beside "my sister is Dana"), unless the words say the first is no longer so. */
const KIN = new Set([
  "sister",
  "brother",
  "mother",
  "father",
  "mum",
  "mom",
  "dad",
  "son",
  "daughter",
  "kid",
  "child",
  "friend",
  "partner",
  "wife",
  "husband",
  "colleague",
  "boss",
]);
const STILL_WORD = /\b(?:now|anymore|any more|changed)\b/iu;
/**
 * Words that say a value was written wrong, not that a new one came: "I spelled it wrong", "misspelled", "typo", or the value spelled out letter by letter
 * ("S-A-O-I-R-S-E"). A relation's name said so is the old name put right, never a second partner (the local bench, 2026-11-23).
 */
const MISSPELT =
  /(?:spel(?:led|t)\s+(?:it|that|this|(?:her|his|their|the)\s+name)?\s*wrong|misspel+(?:ed|t)?|\btypo\b|wrong\s+spelling)|\b(?:\p{L}\s?-\s?){2,}\p{L}\b/iu;
/** A spelling aside after a value, said to make it plain: ", spelled S-A-O-I-R-S-E", " (S-A-O-I-R-S-E)". */
const SPELLING_ASIDE = /\s*(?:[,.;]\s*(?:spel(?:led|t)\s+)?|\(\s*)(?:\p{L}\s?-\s?){2,}\p{L}\s*\)?\.?$|\s*,?\s*spel(?:led|t)\s+\S+\.?$/iu;

/** The words after the last "is" or "are" of a fact, without a "now" the person put before the value. */
function valueAfterIs(text: string): string | undefined {
  const ends = [...text.matchAll(/\b(?:is|are)\s+/giu)].at(-1);
  const value =
    ends === undefined
      ? ""
      : text
          .slice(ends.index + ends[0].length)
          .replace(/^(?:now|currently|actually)\s+/iu, "")
          .trim();
  return value === "" ? undefined : value;
}

const NAMED_LEAD = /^(?:named|called)\s+/iu;
const VALUE_FIRST = /^([^.!?]+?)\s+is\s+(?:the|my|our|their)\s+([\p{L}]+(?:\s+[\p{L}]+){0,2})\s*[.!]?$/iu;

const OWN_VALUE_FIRST = /^([^.!?]+?)\s+is\s+(?:my|our|their|the person['\u2019]s)\s+(\p{L}+(?:\s+\p{L}+){0,2})\s*[.!]?$/iu;

/** One voice for a note: a value first ("Dr Park is their dentist") is "{user}'s dentist is Dr Park.", so the same-thing and correction logic reads it as it reads any note of theirs. Anything else is unchanged. */
export function ownForm(text: string): string {
  const flipped = OWN_VALUE_FIRST.exec(text.trim()) as RegExpExecArray | null;
  const value = flipped?.[1]?.trim() ?? "";
  if (flipped === null || /^(?:the|my|our|their|his|her|your|i|he|she|they|we|you|it|him|them|us|me)\b/iu.test(value) || /\b(?:is|are)\b/iu.test(value)) {
    return text;
  }
  return `{user}'s ${flipped[2]} is ${value}.`;
}

const escaped = (value: string): string => value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function ownerOf(context: KeepContext): RegExp {
  return new RegExp(`^(?:(?:the person|${escaped((context.personName ?? "").trim() || "the person")})['\u2019]s|their)\\s`, "iu");
}

/** A fact with no owner word ("The dentist is Dr Leigh") that the person's own words state is the person's own thing, as one that says "the person's" is. */
function ownThing(text: string, owner: RegExp): boolean {
  return owner.test(text) || /^the\s+(?!person['\u2019]s\b)/iu.test(text.trim());
}

/**
 * The value and the thing a fact is about: "sister is named Rita" and "sister's name is Rita" hold one value, the name; a value first ("Dr Leigh is the dentist") names the thing after its "is the",
 * and reads as the person's own when a note of theirs holds it. No thing when the fact is no one's own.
 */
function valueAndThing(text: string, owner: RegExp): { readonly value: string | undefined; readonly thing: string[] } {
  if (ownThing(text, owner)) {
    return { value: valueAfterIs(text)?.replace(NAMED_LEAD, ""), thing: subjectOf(text) };
  }
  const flipped = VALUE_FIRST.exec(text.trim()) as RegExpExecArray | null;
  return flipped === null
    ? { value: valueAfterIs(text)?.replace(NAMED_LEAD, ""), thing: [] }
    : { value: flipped[1]?.trim(), thing: thingWords(flipped[2] ?? "", false) };
}

/**
 * The one decision of a changed value: the fact's own subject ("locker", from "{user}'s locker is B12"), never the form of what the person typed, names the one live note of theirs that holds the
 * thing, and never a different thing that shares a word ("my gym is now Anytime" leaves "Mira's gym locker is A4" alone): the note whose subject is exactly the thing, else the one note whose
 * subject ends in it when it is one word (the locker of "gym locker") and no other note's does. The value changes in place when it is the same kind as the old, or when the person's own words
 * say it changed. A relation takes a second note unless their words name the old value or say it changed. None when no live note or several fit, or the value cannot stand where the old one does.
 */
function changedNote(fact: Kept, words: string, context: KeepContext): { readonly id: number; readonly text: string } | "same_thing" | undefined {
  const names = { person: context.personName };
  // The person's own thing: their name or "the person's"; a model that has no name to write also says "their" ("Their locker is B12"), which is no third person's.
  const owner = ownerOf(context);
  const mine = (raw: string): string => expandNames(ownForm(expandNames(raw, names)), names);
  const text = mine(fact.text);
  const { value: said0, thing } = valueAndThing(text, owner);
  // A spelling aside is no part of the value: "Saoirse, spelled S-A-O-I-R-S-E" stands where "Sorsha" stood.
  const value = said0?.replace(SPELLING_ASIDE, "");
  if (value === undefined || value === "" || thing.length === 0) {
    return undefined;
  }
  const subjects = context.live
    .filter((note) => note.starter !== true && ownThing(mine(note.text), owner))
    .map((note) => ({ note, subject: subjectOf(mine(note.text)) }));
  // "my locker is now B2" also puts right "my locker at the pool is B1": the thing, then the place that tells it apart.
  const named = (subject: readonly string[]): boolean =>
    subject.join(" ") === thing.join(" ") ||
    (subject.length > thing.length && thing.every((word, at) => subject[at] === word) && /^(?:at|in|on|of|for)$/u.test(subject[thing.length] ?? ""));
  const exact = subjects.filter((each) => named(each.subject));
  const byHead = thing.length === 1 ? subjects.filter((each) => each.subject.at(-1) === thing[0]) : [];
  // The thing with a place or owner after it ("k7q locker at the pool") is still that thing; a plain extra noun ("gym locker" for "gym") is another.
  const qualified = subjects.filter(
    (each) =>
      each.subject.length > thing.length &&
      thing.every((word, at) => each.subject[at] === word) &&
      /^(?:at|in|on|of|for|from|near)$/u.test(each.subject[thing.length] ?? ""),
  );
  const holders = [exact, byHead, qualified].find((found) => found.length > 0) ?? [];
  const [only] = holders;
  if (holders.length !== 1 || only === undefined) {
    return undefined;
  }
  const said = `${fact.quote} ${words}`;
  const was = valueAfterIs(mine(only.note.text))?.replace(NAMED_LEAD, "") ?? "";
  const notWas = was !== "" && new RegExp(`\\bnot\\s+${escaped(was)}`, "iu").test(said);
  const misspelt = MISSPELT.test(said);
  const cue = CHANGE_LEAD.test(fact.quote) || CHANGE_LEAD.test(words) || CHANGE_WORD.test(said) || notWas || misspelt;
  if (KIN.has(only.subject.join(" ")) && valueShape(value.replace(LEAD_PREPOSITION, "")) === "name" && !notWas && !misspelt && !STILL_WORD.test(said)) {
    return undefined;
  }
  // The new value stands in the old one's words: "named" stays where the old note has it.
  const lead = (NAMED_LEAD.exec(valueAfterIs(mine(only.note.text)) ?? "") as RegExpExecArray | null)?.[0] ?? "";
  const swapped = valueSwapped(ownForm(only.note.text), `${lead}${value}`, !cue);
  return swapped === undefined ? "same_thing" : { id: only.note.id, text: swapped };
}

const THIRD_NOUN =
  /^(?:(?:his|her|their|your)\s+)?(?:friend|wife|husband|partner|boss|mom|mum|mother|dad|father|brother|sister|son|daughter|colleague|neighbou?r)(?:['\u2019]s)?\s/iu;

/** The quoted words open with someone else's thing: a possessive name ("Tom's locker is now B12") or a third-party noun as the subject ("my friend's"), never the person's own. */
function namesOther(quote: string, owner: RegExp): boolean {
  const start = quote.trim();
  // "my sister's name is now Rita" is the person's own thing, as "my locker" is: only another's name or noun makes it another's.
  if (/^(?:my|our|i|the person)\b/iu.test(start)) {
    return false;
  }
  if (owner.test(start)) {
    return false;
  }
  return /^\p{Lu}[\p{L}-]*['\u2019]s\s/u.test(start) || THIRD_NOUN.test(start);
}

const LEAD_PREPOSITION = /^(?:at|to|in|on|by|from|for|with|near|before|after|until|since)\s+/iu;

/** The shape of a value without its lead: a time, a code or number ("B12", "4"), a name (every word capitalised), else other (which is never the same kind as anything). */
function valueShape(bare: string): "time" | "code" | "name" | "other" {
  const words = bare.replace(/[.,;:!?]+$/u, "").split(/\s+/u);
  if (/^(?:\d{1,2}(?::\d\d)?\s*(?:am|pm)|\d{1,2}:\d\d|noon|midnight)$/iu.test(words.join(" "))) {
    return "time";
  }
  if (words.length === 1 && /\p{N}/u.test(bare)) {
    return "code";
  }
  // A phone number written in groups ("07700 900842", "+44 7700 900842", "(415) 555-0100") is one number, as a code is.
  if (/^\+?[\d\s().-]+$/u.test(bare.trim()) && (bare.match(/\d/gu) ?? []).length >= 7) {
    return "code";
  }
  return words.every((word) => /^\p{Lu}[\p{L}'’-]*$/u.test(word)) ? "name" : "other";
}

function sameKind(was: string, now: string): boolean {
  const lead = (value: string): string => ((LEAD_PREPOSITION.exec(value.trim()) as RegExpExecArray | null)?.[0] ?? "").trim().toLowerCase();
  const shape = valueShape(was.trim().replace(LEAD_PREPOSITION, ""));
  return lead(was) === lead(now) && shape !== "other" && shape === valueShape(now.trim().replace(LEAD_PREPOSITION, ""));
}

/** A note with the words after its last "is" or "are" (as many as the new value has) replaced by the new value: "Mira's gym locker is A4" with "B12" is "Mira's gym locker is B12". Undefined when it has no such place. */
export function valueSwapped(text: string, value: string, plain = false): string | undefined {
  const wanted = value
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const ends = [...text.matchAll(/\b(?:is|are)\s+/giu)].at(-1);
  if (ends === undefined || wanted.length === 0) {
    return undefined;
  }
  const from = ends.index + ends[0].length;
  const after = [...text.slice(from).matchAll(/\S+/gu)];
  const last = after[wanted.length - 1];
  // Only a value as long as the new one stands cleanly in its place; "Tuesday at noon" with "Wednesday" would leave "Wednesday Tuesday at noon".
  if (last === undefined || after.length !== wanted.length) {
    return undefined;
  }
  // A plain "my X is V" is the same attribute with a new value only when both values open the same way and look alike; else it is a new fact beside.
  if (plain && !sameKind(after.map((word) => word[0]).join(" "), wanted.join(" "))) {
    return undefined;
  }
  const tail = (/[.,;:!?]+$/u.exec(last[0]) as RegExpExecArray | null)?.[0] ?? "";
  const swapped = `${text.slice(0, from)}${wanted.join(" ").replace(/[.,;:!?]+$/u, "")}${tail}${text.slice(from + last.index + last[0].length)}`
    .replaceAll(/\s+/gu, " ")
    .trim();
  return swapped === text.replaceAll(/\s+/gu, " ").trim() ? undefined : swapped;
}

export { claimKey, sameClaim };

function repeatOf(fact: Kept, context: KeepContext): { readonly kept: Kept; readonly reinforces: number; readonly how: "near" | "words" } | undefined {
  // The live notes are read with the name held now, so the fact is compared as read.
  const read = { ...fact, text: expandNames(fact.text, { person: context.personName }) };
  const names = [context.personName ?? "", context.syloName ?? ""];
  const keyed = context.live.find((note) => sameClaim(read.text, expandNames(note.text, { person: context.personName }), names));
  if (keyed !== undefined) {
    return { kept: fact, reinforces: keyed.id, how: "words" };
  }
  const same = dedupeAgainst([read], context.live, context.personName).reinforce[0];
  const near = same === undefined ? nearKnown([read as SweptFact], context.live).reinforce[0] : undefined;
  const byWords = same?.id ?? near?.id;
  const id = byWords ?? sameInMeaning(read.text, context);
  return id === undefined ? undefined : { kept: fact, reinforces: id, how: byWords === undefined ? "near" : "words" };
}

/**
 * What pins a claim to its subject whatever its verb: the digit-bearing tokens, the acronyms and the capitalised words that do not open a sentence, case folded, with the names
 * of the person and their Sylo left out. "PLC means Parallel City" and "PLC stands for Parallel City" share {plc, parallel, city}; two lockers differ in {a4} and {b12}.
 */
export function anchorsOf(text: string, names: readonly string[]): Set<string> {
  const left = new Set(names.flatMap((name) => name.toLowerCase().split(/\s+/u)).filter((word) => word !== ""));
  const found = new Set<string>();
  for (const sentence of text.split(/(?<=[.!?])\s+/u)) {
    const words = sentence.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
    words.forEach((raw, at) => {
      const word = raw.replace(/['’]s$/iu, "");
      const folded = word.toLowerCase();
      if (left.has(folded) || folded === "the" || folded === "person") {
        return;
      }
      const anchored = /\d/u.test(word) || /^\p{Lu}{2,}$/u.test(word) || (at > 0 && /^\p{Lu}/u.test(word) && /\p{Ll}/u.test(word));
      if (anchored) {
        found.add(folded);
      }
    });
  }
  return found;
}

/**
 * A live note that says the same as the candidate in other words: the nearest in meaning whose anchors and polarity are equal and whose cosine clears the bar for its kind. A note
 * with other anchors or the other polarity is never it, whatever the cosine: "likes coffee" is near "doesn't like coffee" in meaning and the opposite of it.
 */
function sameInMeaning(read: string, context: KeepContext): number | undefined {
  if (context.near === undefined || context.near.length === 0) {
    return undefined;
  }
  const names = [context.personName ?? "", context.syloName ?? ""];
  const mine = anchorsOf(read, names);
  const negated = NEGATOR.test(read);
  const kin = kinOf(read);
  const bar = mine.size > 0 ? SAME_WITH_ANCHORS : SAME_BARE;
  const live = new Map(context.live.map((note) => [note.id, note]));
  for (const { id, cosine } of [...context.near].sort((a, b) => b.cosine - a.cosine)) {
    const other = live.get(id);
    if (other === undefined || cosine < bar) {
      continue;
    }
    const text = expandNames(other.text, { person: context.personName });
    const theirs = anchorsOf(text, names);
    if (theirs.size === mine.size && [...mine].every((anchor) => theirs.has(anchor)) && NEGATOR.test(text) === negated && sameSet(kinOf(text), kin)) {
      return id;
    }
  }
  return undefined;
}
