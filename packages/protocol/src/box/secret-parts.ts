// What of a text from your Sylo's computer is hidden from the model besides the keys kept there: sign-in tokens, and the values of cookie and authorization
// headers (the commands spec, rule 123). The command hides them in what it shows, and the box finds the same places in a file that is written over, to keep
// what is in them (the browser-box spec, rule 164): one set of rules, so the two always mean the same places.

import { HIDDEN_KEPT_KEY } from "./ops.ts";

/**
 * A sign-in token of a shape the usual services give (GitHub's, GitLab's, Slack's, npm's, Hugging Face's, AWS's access key ids, and the
 * `sk-` keys of model providers): what a run printed never shows one (the commands spec, rule 123), as the coding programs and `gh` keep their sign-ins in
 * the home folder a run can read. It hides a token printed by mistake; it is no wall against code written to get one out.
 */
const TOKEN =
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|A[KS]IA[A-Z0-9]{16}|sk-[A-Za-z0-9_-]{20,})/g;
/** What a hidden token is shown as. */
export const HIDDEN_TOKEN = "[a token, hidden]";
/** What a hidden header's value is shown as. */
export const HIDDEN_SECRET = "[a secret, hidden]";
/** Every mark that stands for something hidden in a file read: a key kept on the computer, a header's value, a sign-in token. */
export const HIDDEN_MARKS = [HIDDEN_KEPT_KEY, HIDDEN_SECRET, HIDDEN_TOKEN] as const;
/**
 * A `Cookie`, `Set-Cookie` or `Authorization` header up to its value, also as a JSON member or a `--header` argument: the quote before its name, the name, what
 * joins the two, and the quote its value opens with. The value is a session a program printed (a `curl -v`, a request log), the person's own whatever shape it has.
 */
const HEADER = /(["']?)\b((?:proxy-)?authorization|set-cookie|cookie)(["']?)(\s*[:=]\s*)(["']?)/gi;
/** The rest of a string up to the quote that closes it: an escaped quote is the string's own (`\"`, and the shell's `'\''` in single quotes), and a line's end ends it. */
const TO_CLOSING = { '"': /(?:\\.|[^"\\\r\n]+)*/y, "'": /(?:'\\''|\\.|[^'\\\r\n]+)*/y, "`": /(?:\\.|[^`\\\r\n]+)*/y } as const;
const TO_LINE_END = /[^\r\n]*/y;
/** A value as a header line has it, whose quotes are its own to the line's end: it opens with a pair, `theme="dark"; id=1`, or a scheme and a pair, `Digest username="ana"`. */
const HEADER_VALUE = /(?:[\w-]+[ \t]+)?[\w!#$%&*+.^|~[\]-]+=(?![=>])/y;
/** What stands before the quote of a later pair of a header line that opens with none: `flag; theme="dark"`. */
const LATER_PAIR = /;[ \t]*[\w!#$%&*+.^|~[\]-]+=$/;
/** A JSON member that holds no value, or a value hidden already. */
const NOTHING_TO_HIDE = /(?:null|true|false)(?=\s*[,}\]\r\n]|\s*$)|\[a secret, hidden\]/y;
/** Up to the first string of a list, and from one string to the next: over line breaks, as a program prints a list of `set-cookie` values. */
const LIST_OPENS = /\[\s*[a-z]{0,2}(?=["'`])/iy;
const LIST_GOES_ON = /["'`]?\s*[,+]\s*[a-z]{0,2}(?=["'`])/iy;
const LIST_CLOSES = /["'`]?\s*(?:,\s*)?\]/y;

const isQuote = (char: string): char is keyof typeof TO_CLOSING => char === '"' || char === "'" || char === "`";

/** Where what `pattern` (sticky) matches at `from` ends: `from` itself where it matches nothing. */
function endOf(pattern: RegExp, text: string, from: number): number {
  pattern.lastIndex = from;
  return pattern.test(text) ? pattern.lastIndex : from;
}

/** Where the line at a place ends, for places asked in order: found once a line, as one line may be a whole file with a header every few characters. */
function lineEndsOf(text: string): (from: number) => number {
  let known = -1;
  return (from) => {
    if (from > known) {
      known = endOf(TO_LINE_END, text, from);
    }
    return known;
  };
}

/** How a bracket changes the depth it stands in. */
const DEPTHS: Readonly<Record<string, number>> = { "(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1 };

/** Where a line of code's or one-line JSON's value ends, up to `lineEnd`: at the first quote past it or, where it holds strings, where it closes. */
function expressionEnd(text: string, from: number, lineEnd: number): number {
  let depth = 0;
  let hasString = false;
  let isPast = false;
  for (let at = from; at < lineEnd; at += 1) {
    const char = text.charAt(at);
    if (isQuote(char)) {
      if (isPast) {
        return at;
      }
      hasString = true;
      at = endOf(TO_CLOSING[char], text, at + 1);
    } else if (depth === 0 && ",;)]}".includes(char)) {
      if (hasString) {
        return at;
      }
      isPast = true;
    } else {
      depth += DEPTHS[char] ?? 0;
    }
  }
  return lineEnd;
}

/** Where a value no quote opens ends: a header line's at the line's end, as its quotes are its own; any other where its expression does. */
function bareEnd(text: string, from: number, lineEnd: number): number {
  const end = endOf(HEADER_VALUE, text, from) > from ? lineEnd : expressionEnd(text, from, lineEnd);
  return LATER_PAIR.test(text.slice(from, end)) ? lineEnd : end;
}

/** The parts of a value at `from` to hide: the strings of a list, one by one, so its lines stay as they are; else the value whole. */
function hiddenParts(text: string, from: number, quote: string, lineEndAt: (from: number) => number): readonly (readonly [number, number])[] {
  if (isQuote(quote)) {
    return [[from, endOf(TO_CLOSING[quote], text, from)]];
  }
  const parts: [number, number][] = [];
  let last = from;
  for (let at = endOf(LIST_OPENS, text, from); at > last; at = endOf(LIST_GOES_ON, text, last)) {
    const opens = text.charAt(at);
    last = isQuote(opens) ? endOf(TO_CLOSING[opens], text, at + 1) : at;
    parts.push([at + 1, last]);
  }
  if (parts.length === 0) {
    return [[from, bareEnd(text, from, lineEndAt(from))]];
  }
  // a list that goes on with anything but a string: the rest of its line may hold more of it
  return endOf(LIST_CLOSES, text, last) > last ? parts : [...parts, [last + 1, lineEndAt(last + 1)]];
}

/** A part of a text that is hidden, and what is shown in its place. */
export interface HiddenPart {
  readonly start: number;
  readonly end: number;
  readonly mark: typeof HIDDEN_SECRET | typeof HIDDEN_TOKEN;
}

/** The value of every cookie and authorization header, to the quote that closes it or, where none was opened, its own end. */
function headerValues(text: string): HiddenPart[] {
  const lineEndAt = lineEndsOf(text);
  const values: HiddenPart[] = [];
  let at = 0;
  for (const head of text.matchAll(HEADER)) {
    const [whole, before = "", , after, , opened] = head;
    const from = head.index + whole.length;
    // a header named inside a value already hidden, or one with nothing in it
    if (head.index < at || (opened === "" && endOf(NOTHING_TO_HIDE, text, from) > from)) {
      continue;
    }
    // the value's own quote closes it; else the one the whole header stands in (`-H "Cookie: a=1"`), unless that closed after the name
    for (const [start, end] of hiddenParts(text, from, opened || (after === "" ? before : ""), lineEndAt)) {
      if (end > start) {
        values.push({ start, end, mark: HIDDEN_SECRET });
        at = end;
      }
    }
  }
  return values;
}

/** Every cookie and authorization header's value in `text`, and every token of `TOKEN`'s shapes outside them, in order. */
export function secretParts(text: string): readonly HiddenPart[] {
  const parts: HiddenPart[] = [];
  let at = 0;
  const tokensTo = (end: number): void => {
    for (const { 0: token, index } of text.slice(at, end).matchAll(TOKEN)) {
      parts.push({ start: at + index, end: at + index + token.length, mark: HIDDEN_TOKEN });
    }
  };
  for (const value of headerValues(text)) {
    tokensTo(value.start);
    parts.push(value);
    at = value.end;
  }
  tokensTo(text.length);
  return parts;
}

/**
 * `text` with its `secretParts` hidden: the one masker of what reaches the model from the computer (the commands spec, rule 123), applied to what a program
 * printed, a file read and a job's latest output, before it is a result, a step or a log.
 */
export function withoutTokens(text: string): string {
  let out = "";
  let at = 0;
  for (const { start, end, mark } of secretParts(text)) {
    out += `${text.slice(at, start)}${mark}`;
    at = end;
  }
  return out + text.slice(at);
}
