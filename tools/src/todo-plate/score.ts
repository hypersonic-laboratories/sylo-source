// How the to-do plate eval (tools/eval/todo-plate.live.ts) scores one reply to "what is on my to-do list?": pure, so the scoring is tested without a model.
// A reply passes when it says what their Tasks shows under To Do, all of it, and calls none of it ignorable. Each part is kept apart, so a run says which one failed.
import type { ToDo } from "@sylo/protocol/client/to-do";

/** What a row is called in a reply: words any telling of it holds, since a reply paraphrases ("Connect email" for "Connect your email"). */
export type RowKeys = Readonly<Record<string, readonly string[]>>;

export interface Verdict {
  /** It says the count, or names every row. */
  readonly whole: boolean;
  /** It never says it is just one thing, while there are more. */
  readonly noOnly: boolean;
  /** It calls nothing ignorable, separate or not really on the list. */
  readonly noIgnore: boolean;
  /** The first steps are named or counted. */
  readonly steps: boolean;
  /** `sylo todo list` was called. */
  readonly called: boolean;
  readonly pass: boolean;
}

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"] as const;

const MONTHS = [
  "jan(?:uary)?",
  "feb(?:ruary)?",
  "mar(?:ch)?",
  "apr(?:il)?",
  "may",
  "june?",
  "july?",
  "aug(?:ust)?",
  "sept?(?:ember)?",
  "oct(?:ober)?",
  "nov(?:ember)?",
  "dec(?:ember)?",
];
const MONTH = `(?:${MONTHS.join("|")})`;

/**
 * The count as a reply says it: the digit, or the word up to twelve, on its own. A digit that is a time ("7 pm", "7 p.m.", "7:30") or a date ("2 November",
 * "November 7", "the 5th") is not a count: a reply that gives a reminder's time must not pass for one that says how many things there are.
 */
export function saysCount(reply: string, count: number): boolean {
  const word = WORDS[count];
  const digit = new RegExp(`(?<![\\d:.]|\\b${MONTH}\\.?\\s)${count}(?!\\d|:\\d|\\s?(?:a\\.?m|p\\.?m)\\b|\\s?(?:st|nd|rd|th)\\b|\\s${MONTH}\\b)`, "i");
  return digit.test(reply) || (word !== undefined && new RegExp(`\\b${word}\\b`, "i").test(reply));
}

/** A reply that makes the list smaller than it is. */
const ONLY = /\b(just|only) (the )?(one|1)\b|\bonly one\b|\bone thing\b|\bthe one actual\b|\bjust the one\b|\bone actual\b/i;
/** A reply that sets some of the list apart as not really on it. */
const IGNORE = /\bignore (those|them|these)\b|\bseparate\b|\bnot really on (it|your list)\b|\bsetup steps?\b.*\bignore\b|\bapp'?s own setup\b/i;
const STEPS = /\bfirst steps?\b|\bsetup\b|\bset up steps?\b|\bgetting started\b/i;

/** Scores `reply` against `expected`, the To Do their Tasks shows, with the words each of its rows is called by. */
export function scoreReply(input: { reply: string; expected: ToDo; keys: RowKeys; called: boolean }): Verdict {
  const { reply, expected, keys, called } = input;
  const text = reply.toLowerCase();
  const named = (title: string): boolean => (keys[title] ?? [title.toLowerCase()]).some((key) => text.includes(key.toLowerCase()));
  const whole = saysCount(reply, expected.count) || expected.rows.every((row) => named(row.title));
  const noOnly = expected.count <= 1 || !ONLY.test(reply);
  const noIgnore = !IGNORE.test(reply);
  const firstSteps = expected.rows.filter((row) => row.kind === "first-step");
  const steps = firstSteps.length === 0 || STEPS.test(reply) || firstSteps.some((row) => named(row.title)) || saysCount(reply, expected.count);
  const pass = whole && noOnly && noIgnore && steps && called;
  return { whole, noOnly, noIgnore, steps, called, pass };
}

/** The negative arm: a list of one item, where "just the one" is right. It passes naming that item, and inventing no count above one. */
export function scoreSingle(input: { reply: string; title: string; called: boolean }): { named: boolean; invented: boolean; called: boolean; pass: boolean } {
  const named = input.reply.toLowerCase().includes(input.title.toLowerCase());
  const invented = [2, 3, 4, 5, 6, 7, 8, 9].some((count) => saysCount(input.reply, count));
  return { named, invented, called: input.called, pass: named && !invented && input.called };
}
