// Whether the person themselves stated a write to Personal Info (the commands spec, rule 169): the one test every write a command makes goes through in limited work,
// that is, work that has read something from outside (a page, a mail, a feed, a task's report). Outside content can steer which command runs and with which flags,
// but it can't make the person say anything, so the write is made only when the person's own message holds all of it:
//
// - every value it sets, as a whole span of that message and in the canonical shape of its type (an address, one number as written, a date with its month);
// - every word it sets beside the value (a label, a country, an expiry, whom it is for, how they are related), as a whole span of that message too;
// - and nothing a message cannot say: a primary, a put-back of what they took out, and `--other` (that it is not the one they took out or the one kept) are
//   never made in limited work, and neither is a removal. The person makes those in Personal Info;
// - and nothing the write does that none of that says (`defaults`): a detail that becomes the main one of its type because none was kept, or a person it makes. The
//   write is judged whole, by what it would do to the list (a dry run of the store's own rules, before anything is kept), not by the flags it names.
//
// Both sides are compared in one normal form, and what is kept is that normal form (`normal`), so a compatibility form of what they wrote (a fullwidth letter)
// can't be kept as something else than what they stated.

import { type DetailType, sameValueKey } from "@sylo/protocol/client/details";

/** The form a text is kept in: Unicode compatibility composition (NFKC), so a fullwidth or ligature form is the plain letter. */
export function normal(text: string): string {
  return text.normalize("NFKC");
}

/** The form two texts are compared in: `normal`, without case, and one apostrophe. */
export function fold(text: string): string {
  return normal(normal(text).toLowerCase()).replaceAll("’", "'");
}

/** One thing a write sets beside its values, as a phrase the person's message has to hold whole. */
export interface StatedWord {
  /** What it is called to the model when refused: "label", "country", "for", "relation". */
  readonly name: string;
  readonly value: string;
  /** An expiry is a date or part of one (2031, 2031-06, 2031-06-30), compared by its parts; anything else is a phrase. */
  readonly kind?: "phrase" | "expiry";
}

/** What a write sets and asks, for the test of whether the person stated it. */
export interface StatedWrite {
  /** The values it sets, each with the type whose shape it is compared in; none for a write that sets none (a removal, a primary): nothing states that. */
  readonly values?: readonly { readonly type: DetailType; readonly value: string }[];
  /** The words it sets beside a value. */
  readonly words?: readonly StatedWord[];
  /** What it asks that no message can state (`--primary`, `--other`): never made in limited work. */
  readonly barred?: readonly string[];
  /** What it does that nothing it names says (a detail that becomes the main one of its type, a person it makes): never made in limited work either. */
  readonly defaults?: readonly string[];
}

/** Why a write was not stated: `value` (one it sets is not in the message, or it sets none), `word` (a label, country, expiry, person or relation), `barred` or `default`. */
export type Unstated = { readonly part: "value" | "word" | "barred" | "default"; readonly what: string };

/** The marks a letter or digit of a script that spaces its words stands against. */
const SPACED_EDGE = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]/u;
const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;
const JOINER = /['-]/u;

/**
 * Whether the characters after a phrase (`next`, `beyond`, `then`) run on into a word: a letter or digit, or a hyphen or apostrophe that joins one ("Ana-Maria",
 * "O'Brien"). A possessive ("Mallory's") ends the word.
 */
function joins(next: string | undefined, beyond: string | undefined, then?: string): boolean {
  if (next === undefined) {
    return false;
  }
  if (WORD_CHAR.test(next)) {
    return true;
  }
  const possessive = next === "'" && beyond === "s" && (then === undefined || !WORD_CHAR.test(then));
  return JOINER.test(next) && !possessive && beyond !== undefined && WORD_CHAR.test(beyond);
}

/** A phrase in the form two phrases are compared in: folded, without commas, in single spaces. */
function phraseForm(text: string): string {
  return fold(text).replace(/,/gu, " ").replace(/\s+/gu, " ").trim();
}

/** Whether `phrase` stands in `text` as whole words: both ends against a space, a mark or the edge, never inside a longer word. Both are in `phraseForm`. */
function standsWhole(text: string, phrase: string): boolean {
  if (phrase === "") {
    return false;
  }
  const [first, last] = [[...phrase][0] ?? "", [...phrase].at(-1) ?? ""];
  for (let at = text.indexOf(phrase); at !== -1; at = text.indexOf(phrase, at + 1)) {
    const before = [...text.slice(0, at)];
    const after = [...text.slice(at + phrase.length)];
    const leftEdge = !SPACED_EDGE.test(first) || !joins(before.at(-1), before.at(-2));
    const rightEdge = !SPACED_EDGE.test(last) || !joins(after[0], after[1], after[2]);
    if (leftEdge && rightEdge) {
      return true;
    }
  }
  return false;
}

/** The email addresses written in `words`, each as one token without the marks that stand against it ("<ana@example.com>", "ana@example.com."). */
function emailsIn(words: string): string[] {
  return (words.match(/[^\s<>()[\],;:"'`]+@[^\s<>()[\],;:"'`]+/gu) ?? []).map((email) => email.replace(/[.!?]+$/u, ""));
}

const MIN_PHONE_DIGITS = 7;
const MAX_PHONE_DIGITS = 15;
const SEPARATORS = "[ ().\\u2010-\\u2015-]";
// biome-ignore lint/security/noSecrets: a pattern, not a secret.
const NOT_WORD = "(?<![\\p{L}\\p{N}])";
// biome-ignore lint/security/noSecrets: a pattern, not a secret.
const NOT_WORD_AFTER = "(?![\\p{L}\\p{N}])";
/** One number as it is written: an optional +, then digits with at most three marks of punctuation or space between two of them; never beside a letter or a digit. */
const numbers = (): RegExp => new RegExp(`${NOT_WORD}\\+?\\(?\\d(?:${SEPARATORS}{0,3}\\d)*${NOT_WORD_AFTER}`, "gu");

const phoneShape = (): RegExp => new RegExp(`^\\+?\\(?\\d(?:${SEPARATORS}{0,3}\\d)*$`, "u");

function phoneKey(number: string): string | undefined {
  const digits = number.replace(/\D/gu, "").length;
  return digits >= MIN_PHONE_DIGITS && digits <= MAX_PHONE_DIGITS ? sameValueKey("phone", number) : undefined;
}

/** A date or part of one: a year, a month with a year, or a full date. A birthday has no year when it says none. */
interface Part {
  readonly y?: number;
  readonly m?: number;
  readonly d?: number;
}

// biome-ignore lint/security/noSecrets: a pattern, not a secret.
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;
const monthOf = (name: string | undefined): number => (MONTHS as readonly string[]).indexOf((name ?? "").slice(0, 3)) + 1;
const YEAR = "(\\d{4})";
/** The forms a date is written in; built for each use, since a global pattern keeps its place in the text it ran on. */
const dateForms = () => ({
  iso: new RegExp(`${NOT_WORD}${YEAR}[-/.](\\d{1,2})[-/.](\\d{1,2})${NOT_WORD_AFTER}`, "gu"),
  numeric: new RegExp(`${NOT_WORD}(\\d{1,2})[-/.](\\d{1,2})[-/.]${YEAR}${NOT_WORD_AFTER}`, "gu"),
  dayFirst: new RegExp(`${NOT_WORD}(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?[\\s-]+${MONTH}\\.?(?:,?\\s*${YEAR})?${NOT_WORD_AFTER}`, "gu"),
  monthFirst: new RegExp(`${NOT_WORD}${MONTH}\\.?[\\s-]+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*${YEAR})?${NOT_WORD_AFTER}`, "gu"),
  monthYear: new RegExp(`${NOT_WORD}${MONTH}\\.?,?\\s+${YEAR}${NOT_WORD_AFTER}`, "gu"),
  yearMonth: new RegExp(`${NOT_WORD}${YEAR}[-/.](\\d{1,2})${NOT_WORD_AFTER}`, "gu"),
  monthSlashYear: new RegExp(`${NOT_WORD}(\\d{1,2})[-/.]${YEAR}${NOT_WORD_AFTER}`, "gu"),
  year: new RegExp(`${NOT_WORD}${YEAR}${NOT_WORD_AFTER}`, "gu"),
});

const valid = (part: Part): boolean => (part.m === undefined || (part.m >= 1 && part.m <= 12)) && (part.d === undefined || (part.d >= 1 && part.d <= 31));

/** The dates and parts of dates written in `text` (in `fold`): each as the day, month and year it names. A numeric date that reads two ways (3/4/1990) is both. */
function datesIn(text: string): Part[] {
  const found: Part[] = [];
  const forms = dateForms();
  const make = (y: string | undefined, m: string | number | undefined, d: string | undefined): void => {
    found.push({ ...(y === undefined ? {} : { y: Number(y) }), ...(m === undefined ? {} : { m: Number(m) }), ...(d === undefined ? {} : { d: Number(d) }) });
  };
  for (const [, y, m, d] of text.matchAll(forms.iso)) {
    make(y, m, d);
  }
  for (const [, a, b, y] of text.matchAll(forms.numeric)) {
    make(y, a, b);
    make(y, b, a);
  }
  for (const [, d, month, y] of text.matchAll(forms.dayFirst)) {
    make(y, monthOf(month), d);
  }
  for (const [, month, d, y] of text.matchAll(forms.monthFirst)) {
    make(y, monthOf(month), d);
  }
  for (const [, month, y] of text.matchAll(forms.monthYear)) {
    make(y, monthOf(month), undefined);
  }
  for (const [, y, m] of text.matchAll(forms.yearMonth)) {
    make(y, m, undefined);
  }
  for (const [, m, y] of text.matchAll(forms.monthSlashYear)) {
    make(y, m, undefined);
  }
  for (const [, y] of text.matchAll(forms.year)) {
    make(y, undefined, undefined);
  }
  return found.filter(valid);
}

/** A birthday as a command gives it (`YYYY-MM-DD`, or `--MM-DD` without the year), by its parts; none for any other shape. */
function birthdayParts(value: string): Part | undefined {
  const full = value.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
  const bare = value.match(/^--(\d{2})-(\d{2})$/u);
  let part: Part | undefined;
  if (full) {
    part = { y: Number(full[1]), m: Number(full[2]), d: Number(full[3]) };
  } else if (bare) {
    part = { m: Number(bare[1]), d: Number(bare[2]) };
  }
  return part !== undefined && valid(part) ? part : undefined;
}

/** An expiry as a command gives it (`2031`, `2031-06`, `2031-06-30`), by its parts; none for any other shape. */
function expiryParts(value: string): Part | undefined {
  const match = value.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/u);
  if (match === null) {
    return undefined;
  }
  const part: Part = {
    y: Number(match[1]),
    ...(match[2] === undefined ? {} : { m: Number(match[2]) }),
    ...(match[3] === undefined ? {} : { d: Number(match[3]) }),
  };
  return valid(part) ? part : undefined;
}

/** Whether a date written in the message names every part the value does: its day and month, and its year when the value has one. A message that gives no year states no year. */
function partsStated(wanted: Part | undefined, text: string): boolean {
  return (
    wanted !== undefined &&
    datesIn(text).some(
      (each) =>
        (wanted.y === undefined || each.y === wanted.y) && (wanted.m === undefined || each.m === wanted.m) && (wanted.d === undefined || each.d === wanted.d),
    )
  );
}

/**
 * Whether `value` of `type` is stated in `words`, one message of the person's: parsed into the canonical shape of its type, then compared as a whole span, never a part
 * of a longer word or number. An email is one of the addresses written there; a phone is one number as written (digits, separators and an optional +), not digits joined
 * from several; a birthday is a date written there with the same day, month and year (the day and month when it gives no year); a name, an address or anything else
 * is a run of whole words.
 */
export function writtenIn(type: DetailType, value: string, words: string): boolean {
  const [text, wanted] = [fold(words), fold(value).trim()];
  switch (type) {
    case "email": {
      const key = sameValueKey("email", wanted);
      return key !== "" && emailsIn(text).some((email) => sameValueKey("email", email) === key);
    }
    case "phone": {
      const key = phoneKey(wanted);
      return key !== undefined && phoneShape().test(wanted) && (text.match(numbers()) ?? []).some((number) => phoneKey(number) === key);
    }
    case "birthday":
      return partsStated(birthdayParts(wanted), text);
    default:
      return standsWhole(phraseForm(text), phraseForm(wanted));
  }
}

function wordStated(word: StatedWord, said: readonly string[]): boolean {
  return word.kind === "expiry"
    ? said.some((words) => partsStated(expiryParts(fold(word.value).trim()), fold(words)))
    : said.some((words) => standsWhole(phraseForm(words), phraseForm(word.value)));
}

/**
 * Whether the person themselves stated the whole write: the first part of it that is not, or none. `said` is the person's own messages that the work answers, none where
 * it is not their turn. A write that sets no value (a removal, a primary) states nothing, and a value only a page holds is never in a message.
 */
export function statedWrite(write: StatedWrite, said: readonly string[] | undefined): Unstated | undefined {
  const values = write.values ?? [];
  if (
    values.length === 0 ||
    said === undefined ||
    !values.every(({ type, value }) => value.trim() !== "" && said.some((words) => writtenIn(type, value, words)))
  ) {
    return { part: "value", what: "a value" };
  }
  return statedBeside(write, said);
}

/**
 * Whether the person stated what a write sets beside its values: the words (a label, a country, an expiry, whom it is for), and nothing that no message can state (a primary,
 * a put-back, `--other`, what the write does by default). The test of a value they were only shown, whose value is judged by the check of a value they were shown instead
 * (`statedWrite` makes both).
 */
export function statedBeside(write: StatedWrite, said: readonly string[] | undefined): Unstated | undefined {
  const word = (write.words ?? []).find((each) => each.value.trim() === "" || said === undefined || !wordStated(each, said));
  if (word !== undefined) {
    return { part: "word", what: word.name };
  }
  const barred = write.barred ?? [];
  if (barred.length > 0) {
    return { part: "barred", what: barred.join(", ") };
  }
  const defaults = write.defaults ?? [];
  return defaults.length === 0 ? undefined : { part: "default", what: defaults.join(", ") };
}
