// What Sylo keeps (the client protocol, rules 155 to 165): the person's one setting for their notes, the same on every device. Whether your
// Sylo adds notes at all (`remember`), whether devices show what it noted (`say`), and the topics it leaves out of what it writes (`leaveOut`).
// This file holds what both sides must agree on to the character: what a left-out topic may hold, how a typed one is made into the one kept,
// and how a topic is matched against a note's words. The server enforces; a client uses the same checks so it never sends what is refused.
import { utf8Length } from "../json.ts";

/** The most topics the person leaves out. */
export const MAX_LEFT_OUT = 8;
/** The most a left-out topic holds, in Unicode code points. */
export const MAX_LEFT_OUT_TOPIC = 32;
/**
 * The most the left-out topics hold together, in UTF-8 bytes: 8 topics of 16 ASCII characters, or 4 of 32. Every prompt carries the list,
 * and a prompt's size is bounded by its bytes, so the list's bytes are what is capped, low enough that the list leaves the prompt room: a
 * script of several bytes a letter gets fewer letters, not a larger prompt. A list at this limit is full, whatever the count of its topics.
 */
export const MAX_LEFT_OUT_BYTES = 128;

/** The setting itself: what a device sets and the server keeps. */
export interface KeepingSetting {
  /** "Remember new things": off, your Sylo adds no note. */
  readonly remember: boolean;
  /** Whether devices show what your Sylo noted, changed or forgot in Chat. Devices act on it; the server only carries it. */
  readonly say: boolean;
  /** Topics, as kept (see `keptTopic`): a new note or imported line whose words match one is not written. */
  readonly leaveOut: readonly string[];
}

/** What holds until the person sets anything: your Sylo remembers, devices say so, and nothing is left out. */
export const DEFAULT_KEEPING: KeepingSetting = Object.freeze({ remember: true, say: true, leaveOut: Object.freeze([]) as readonly string[] });

/** Why a setting can't be kept. */
export const keepingProblems = ["topic_empty", "topic_too_long", "topic_characters", "too_many", "topic_twice", "too_long_together"] as const;
export type KeepingProblem = (typeof keepingProblems)[number];

// Apostrophes and hyphens as people's keyboards write them, each read as the plain one.
const APOSTROPHES = /[‘’ʼ]/gu;
const HYPHENS = /[‐-―−]/gu;
/**
 * The code points that are never shown: soft hyphens, zero-width joiners and spaces, bidirectional controls, variation selectors, tag
 * characters, blank fillers. They are Unicode's Default_Ignorable_Code_Point, written out as ranges so that every runtime that checks a
 * topic, whatever version of Unicode it carries and whichever properties its expressions know, agrees on them to the code point.
 */
export const UNSEEN_RANGES: readonly (readonly [number, number])[] = Object.freeze([
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfff8],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
] as const);
/**
 * Letters, by Unicode's categories, that a topic holds none of, since they are drawn like a sign and the prompt writes the topics between
 * quotes: the click letters U+01C0 to U+01C3 (drawn like a vertical line, a double one, and an exclamation mark), and the spacing
 * modifier letters U+02B9 to U+02FF (primes drawn like quotes, a colon, raised lines and hooks), all but the three a language is written
 * with: U+02BB, the ʻokina of Hawaiian, and U+02BE and U+02BF, the half rings Arabic and Hebrew are transliterated with. This is defence
 * in depth and a short list, not every letter of every script that looks like a sign: the Lisu tone letters, which a Lisu word is written
 * with, pass. What the model is told to rely on is the prompt's own words, that the list is the person's setting.
 */
export const SIGN_LIKE_RANGES: readonly (readonly [number, number])[] = Object.freeze([
  [0x1c0, 0x1c3],
  [0x2b9, 0x2ba],
  [0x2bc, 0x2bd],
  [0x2c0, 0x2ff],
] as const);
const SIGN_LIKE = new RegExp(`[${SIGN_LIKE_RANGES.map(([from, to]) => `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`).join("")}]`, "u");
const UNSEEN = new RegExp(`[${UNSEEN_RANGES.map(([from, to]) => `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`).join("")}]`, "gu");
// A topic as kept: it starts with a letter or a digit, and holds letters, marks, digits, single spaces, hyphens and apostrophes of any
// script, and nothing else. So no control character, line break, quote, bracket, colon, full stop, slash or symbol; and, of the letters
// some script draws like one of those, none of `SIGN_LIKE_RANGES`. Other such letters pass (U+A4F8, a Lisu tone letter drawn like a full
// stop), as do words that read as an instruction. Nothing that is enforced rests on how a topic looks.
const TOPIC = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} '-]*$/u;

/**
 * A topic the person typed, as it is kept: in Unicode's NFKC form, a typographic apostrophe or hyphen as the plain one, each run of white
 * space as one space, and none at either end. What this answers may still be refused: `topicProblem` says.
 */
export function keptTopic(typed: string): string {
  return typed.normalize("NFKC").replace(APOSTROPHES, "'").replace(HYPHENS, "-").replace(/\s+/gu, " ").trim();
}

/**
 * Why `topic` can't be a left-out topic, if it can't: it must be as `keptTopic` writes it, 1 to 32 code points of the characters above.
 * Every reader of a setting goes through it: the frames from either side, the shared session, both stores as they keep and as they read
 * what they kept, the read-back and the prompt. So a setting kept before a character was refused reads as one that can't be read.
 */
export function topicProblem(topic: string): KeepingProblem | undefined {
  if (topic === "") {
    return "topic_empty";
  }
  if (codePoints(topic) > MAX_LEFT_OUT_TOPIC) {
    return "topic_too_long";
  }
  // Its characters, with none that isn't shown and none of the letters drawn like signs; and written as `keptTopic` writes it, so in NFKC,
  // with no two spaces in a row and none at its end.
  if (topic.search(UNSEEN) !== -1 || SIGN_LIKE.test(topic) || !TOPIC.test(topic) || keptTopic(topic) !== topic) {
    return "topic_characters";
  }
  return undefined;
}

/**
 * Why `topics` can't be the left-out topics, if they can't: at most 8, each one a topic, none twice once compared without case, and at
 * most 128 bytes of UTF-8 together.
 */
export function leaveOutProblem(topics: readonly string[]): KeepingProblem | undefined {
  if (topics.length > MAX_LEFT_OUT) {
    return "too_many";
  }
  const each = topics.map(topicProblem).find((problem) => problem !== undefined);
  if (each !== undefined) {
    return each;
  }
  if (new Set(topics.map(compared)).size !== topics.length) {
    return "topic_twice";
  }
  return utf8Length(topics.join("")) > MAX_LEFT_OUT_BYTES ? "too_long_together" : undefined;
}

/** Why `setting` can't be kept, if it can't. */
export function keepingProblem(setting: KeepingSetting): KeepingProblem | undefined {
  return leaveOutProblem(setting.leaveOut);
}

/** Whether two settings say the same: the same switches, and the same topics in the same order. */
export function sameKeeping(one: KeepingSetting, other: KeepingSetting): boolean {
  return (
    one.remember === other.remember &&
    one.say === other.say &&
    one.leaveOut.length === other.leaveOut.length &&
    one.leaveOut.every((topic, at) => topic === other.leaveOut[at])
  );
}

// What else no screen draws, which a note's words may hold though a topic may not: every control character but the white space among them
// (U+0009 to U+000D, and U+0085, the next line), and every format character. A word written through one of them reads on a screen as
// the word, so it is found as the word.
const UNSHOWN = new RegExp(
  `[${[
    [0x00, 0x08],
    [0x0e, 0x1f],
    [0x7f, 0x84],
    [0x86, 0x9f],
  ]
    .map(([from, to]) => `\\u{${(from ?? 0).toString(16)}}-\\u{${(to ?? 0).toString(16)}}`)
    .join("")}\\p{Cf}]`,
  "gu",
);
// The one white space character an expression's `\s` leaves out.
const NEXT_LINE = /\u{85}/gu;

/**
 * Text as topics are compared with it (rule 160): NFKC, apostrophes and hyphens as the plain ones, what is never shown taken out, with
 * every other control and format character but white space, and letters without case: upper-cased, then lower-cased, by Unicode's own
 * case conversion with no language's rules.
 */
export function compared(text: string): string {
  return text
    .normalize("NFKC")
    .replace(APOSTROPHES, "'")
    .replace(HYPHENS, "-")
    .replace(UNSEEN, "")
    .replace(UNSHOWN, "")
    .replace(NEXT_LINE, " ")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFKC");
}

/**
 * A note's subject's name as subjects are told apart: in the form left-out topics are compared in (`compared`: NFKC, plain apostrophes
 * and hyphens, nothing that is never shown, no case), each run of white space one space and none at either end. Two names with one key
 * are one subject, whatever their spelling.
 */
export function subjectKey(name: string): string {
  // Made afresh each time and kept nowhere: a name remembered here would outlive the Sylo whose person it names, in an isolate that serves many.
  return compared(name).replace(/\s+/gu, " ").trim();
}

// Scripts written with no space between words: a letter or a digit of one of them stands as a word of its own, so a topic in such a script
// is found wherever its characters are.
const UNSPACED = ["Han", "Hiragana", "Katakana", "Thai", "Lao", "Khmer", "Myanmar"].map((script) => `\\p{sc=${script}}`).join("");
// What continues a word: a mark, which belongs to the character before it, and a letter or a digit of a script that writes spaces between
// its words.
const JOINS = `(?:\\p{M}|(?![${UNSPACED}])[\\p{L}\\p{N}])`;
const SYNTAX = /[\\^$.*+?()[\]{}|/]/gu;
// Made when a topic is first matched, which only the server does: a client checks topics and never matches them, so it never needs an
// expression its runtime might not know (a script's name, a look behind).
let standsAlone: RegExp | undefined;

/** The expression that finds one kept topic in compared text: its words in order, any white space between them, a whole word at each end. */
function finder(topic: string): RegExp {
  standsAlone ??= new RegExp(`^[${UNSPACED}]$`, "u");
  const words = compared(topic).split(" ");
  const first = Array.from(words[0] ?? "")[0] ?? "";
  const last = Array.from(words.at(-1) ?? "").at(-1) ?? "";
  const before = standsAlone.test(first) ? "" : `(?<!${JOINS})`;
  const after = standsAlone.test(last) ? "(?!\\p{M})" : `(?!${JOINS})`;
  return new RegExp(`${before}${words.map((word) => word.replace(SYNTAX, "\\$&")).join("\\s+")}${after}`, "u");
}

/**
 * Whether any of `topics` is in any of `words` (rule 160): a note's text, its topic label and the name of each subject it is said to be
 * about, each looked at apart. The match is on what is written, never on what is meant: the topic's own words, in order, as whole
 * words, whatever the case. No plural, tense, synonym, translation or paraphrase is found, and an accent or a full stop inside a word
 * makes it another word.
 */
export function leftOutBy(topics: readonly string[], words: readonly (string | undefined)[]): boolean {
  const texts = words.flatMap((text) => (text === undefined ? [] : [compared(text)]));
  return topics.some((topic) => {
    const find = finder(topic);
    return texts.some((text) => find.test(text));
  });
}

function codePoints(text: string): number {
  let length = 0;
  for (const _ of text) {
    length += 1;
  }
  return length;
}
