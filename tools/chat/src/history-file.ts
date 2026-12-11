// A history file: a person's conversations with another assistant, as `--import-history` takes them, and the deep import's body the app would send of them
// (client protocol, change `history_import`). Pure: it reads no file, no clock and no time zone.
//
//   {
//     "from": "file",                      // optional: where the history came from (the protocol's origins); "file" unless given
//     "conversations": [
//       {
//         "day": "2023-05-20",             // optional: the conversation's day or time, taken by a message that names none
//         "messages": [
//           { "role": "person", "text": "I adopted a beagle called Juno.", "day": "2023-05-20" },
//           { "role": "other", "text": "Congratulations!", "at": 1684584060000 }
//         ]
//       }
//     ]
//   }
//
// A message is dated by `at` (milliseconds since the epoch) or by `day` (`YYYY-MM-DD`, the person's own calendar day). A day is sent as noon UTC of that day, which is
// the same calendar day in every zone from eleven hours behind UTC to eleven ahead; messages of one day keep the order of the file. A message that names neither
// takes its conversation's, else the time of the message before it in the conversation; one with none of these is left out and counted, as the app leaves it out.
//
// What goes to your Sylo is what the app's own deep import sends (`historyOf` in the app, whose rules these are): the person's messages alone, each with the
// opening of the other side's message it follows (context to read it by, cut to 200 code points by the protocol), code fences removed and white space folded,
// an exact repeat within a conversation left out. The other side's messages are never sent as messages.
import { MAX_HISTORY_BYTES, type SourceOrigin, sourceOrigins } from "@sylo/protocol/client/frames";
import { buildHistory, type HistoryMessage, historyAnswer, historyReply, historyWords } from "@sylo/protocol/client/history";
import { historyProblem } from "@sylo/protocol/client/imports";

export const HISTORY_ROLES = ["person", "other"] as const;
export type HistoryRole = (typeof HISTORY_ROLES)[number];

export interface HistoryFileMessage {
  readonly role: HistoryRole;
  readonly text: string;
  readonly at?: number;
  readonly day?: string;
}

export interface HistoryFileConversation {
  readonly at?: number;
  readonly day?: string;
  readonly messages: readonly HistoryFileMessage[];
}

export interface HistoryFile {
  readonly from?: SourceOrigin;
  readonly conversations: readonly HistoryFileConversation[];
}

/** The origin a history file is sent under when it names none. */
export const DEFAULT_ORIGIN: SourceOrigin = "file";
/** The most code points read of the other side's message a person's follows, before the protocol cuts it to its 200: what the app reads of one. */
const REPLY_READ = 1000;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/u;
const HALF_DAY_MS = 12 * 60 * 60_000;
/** The latest `at` a file may give: the last millisecond a JavaScript date has. */
const MAX_AT = 8_640_000_000_000_000;

export type ReadHistoryFile = { readonly ok: true; readonly file: HistoryFile } | { readonly ok: false; readonly problem: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Noon UTC of a `YYYY-MM-DD` day, or undefined for a day the calendar doesn't have. */
export function noonOf(day: string): number | undefined {
  const [, year, month, date] = day.match(DAY) ?? [];
  if (year === undefined || month === undefined || date === undefined) {
    return undefined;
  }
  const at = Date.UTC(Number(year), Number(month) - 1, Number(date)) + HALF_DAY_MS;
  return new Date(at).toISOString().slice(0, 10) === day ? at : undefined;
}

/** What is wrong with a time a conversation or a message gives, or undefined: at most one of `at` and `day`, each as the format holds it. */
function timeProblem(value: Record<string, unknown>): string | undefined {
  const { at, day } = value;
  if (at !== undefined && day !== undefined) {
    return "gives both at and day: one of them";
  }
  if (at !== undefined && !(typeof at === "number" && Number.isSafeInteger(at) && at >= 0 && at <= MAX_AT)) {
    return "at is milliseconds since the epoch, a whole number";
  }
  if (day !== undefined && !(typeof day === "string" && noonOf(day) !== undefined)) {
    return "day is a calendar day, YYYY-MM-DD";
  }
  return undefined;
}

function messageProblem(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return "is not an object";
  }
  if (!(HISTORY_ROLES as readonly unknown[]).includes(value.role)) {
    return `role is one of ${HISTORY_ROLES.join(", ")}`;
  }
  if (typeof value.text !== "string") {
    return "text is a string";
  }
  const extra = Object.keys(value).find((key) => !["role", "text", "at", "day"].includes(key));
  return extra === undefined ? timeProblem(value) : `has a member the format doesn't: ${extra}`;
}

function conversationProblem(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return "is not an object";
  }
  if (!Array.isArray(value.messages)) {
    return "has no messages";
  }
  const extra = Object.keys(value).find((key) => !["messages", "at", "day"].includes(key));
  if (extra !== undefined) {
    return `has a member the format doesn't: ${extra}`;
  }
  const own = timeProblem(value);
  if (own !== undefined) {
    return own;
  }
  for (const [at, message] of value.messages.entries()) {
    const problem = messageProblem(message);
    if (problem !== undefined) {
      return `message ${at + 1} ${problem}`;
    }
  }
  return undefined;
}

/** A history file from JSON as it was parsed: the file, or what is wrong with it in a line that holds none of its words. */
export function readHistoryFile(value: unknown): ReadHistoryFile {
  if (!isRecord(value) || !Array.isArray(value.conversations)) {
    return { ok: false, problem: "a history file is an object with conversations" };
  }
  const extra = Object.keys(value).find((key) => key !== "from" && key !== "conversations");
  if (extra !== undefined) {
    return { ok: false, problem: `a history file has a member the format doesn't: ${extra}` };
  }
  if (value.from !== undefined && !(sourceOrigins as readonly unknown[]).includes(value.from)) {
    return { ok: false, problem: `from is one of ${sourceOrigins.join(", ")}` };
  }
  for (const [at, conversation] of value.conversations.entries()) {
    const problem = conversationProblem(conversation);
    if (problem !== undefined) {
      return { ok: false, problem: `conversation ${at + 1} ${problem}` };
    }
  }
  return { ok: true, file: value as unknown as HistoryFile };
}

/** A history file's body, ready to send, and what was counted making it. */
export interface FileHistory {
  /** The body (`buildHistory`): a header line and a line for each of the person's messages; empty when the file held none that can go. */
  readonly text: string;
  readonly from: SourceOrigin;
  /** The person's messages in the body, and the conversations they belong to. */
  readonly messages: number;
  readonly conversations: number;
  /** The person's messages the file held, before any were left out. */
  readonly held: number;
  /** Left out: no time that could be told, an exact repeat within its conversation, and nothing left of the words once folded. */
  readonly undated: number;
  readonly repeats: number;
  readonly empty: number;
  /** The other side's messages the file held, and how many of the person's lines carry the opening of one as context. */
  readonly others: number;
  readonly replies: number;
  /** The days (`YYYY-MM-DD`, UTC) of the first and last message; none when there are no messages. */
  readonly firstDay?: string;
  readonly lastDay?: string;
  /** UTF-8 bytes of `text`. */
  readonly bytes: number;
  /** Why the body can't be sent, when it can't: nothing in it, or more than a history import holds. */
  readonly problem?: "empty" | "too_large" | "malformed";
}

/** The opening of the other side's message, as the app reads one: its first `REPLY_READ` code points; undefined when it holds nothing. */
function opening(text: string): string | undefined {
  if (text.trim() === "") {
    return undefined;
  }
  return Array.from(text.slice(0, REPLY_READ * 2))
    .slice(0, REPLY_READ)
    .join("");
}

const timeOf = (given: { readonly at?: number; readonly day?: string }): number | undefined =>
  given.at ?? (given.day === undefined ? undefined : noonOf(given.day));

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

interface Counts {
  held: number;
  undated: number;
  repeats: number;
  empty: number;
  others: number;
  replies: number;
}

/** One of the person's messages as a line (its words folded, its time, the reply it follows), or why it is left out; a repeat still has its time. */
type Line =
  | { readonly left: "empty" | "undated" }
  | { readonly left: "repeats"; readonly at: number }
  | { readonly left?: never; readonly at: number; readonly t: string; readonly r?: string };

function lineOf(
  said: HistoryFileMessage,
  talk: { readonly at: number | undefined; readonly before: number | undefined; readonly seen: ReadonlySet<string> },
  answered: string | undefined,
): Line {
  const t = historyWords(said.text);
  if (t === undefined) {
    return { left: "empty" };
  }
  const at = timeOf(said) ?? talk.at ?? talk.before;
  if (at === undefined) {
    return { left: "undated" };
  }
  if (talk.seen.has(t)) {
    return { left: "repeats", at };
  }
  const r = answered === undefined ? undefined : historyReply(answered);
  return { at, t, ...(r === undefined ? {} : { r }) };
}

/** One conversation's lines, in its order, with what was left out counted: the app's rules (`historyOf` there), one for one. */
function messagesOf(conversation: number, talk: HistoryFileConversation, counts: Counts, withAnswers = false): HistoryMessage[] {
  const messages: HistoryMessage[] = [];
  const seen = new Set<string>();
  const talkAt = timeOf(talk);
  let before: number | undefined;
  let reply: string | undefined;
  const answers = new Answers(messages, withAnswers);
  for (const said of talk.messages) {
    if (said.role === "other") {
      counts.others += 1;
      reply = opening(said.text) ?? reply;
      answers.heard(said.text);
      continue;
    }
    answers.end();
    counts.held += 1;
    const line = lineOf(said, { at: talkAt, before, seen }, reply);
    reply = undefined;
    // A message with a time gives it to the next one that has none, kept or not.
    before = "at" in line ? line.at : before;
    if (line.left !== undefined) {
      counts[line.left] += 1;
      continue;
    }
    seen.add(line.t);
    counts.replies += line.r === undefined ? 0 : 1;
    messages.push({ conversation, at: line.at, t: line.t, ...(line.r === undefined ? {} : { r: line.r }) });
    answers.begin();
  }
  answers.end();
  return messages;
}

/**
 * The other side's answers (`a`) as one conversation's messages are made: the other side's messages after a kept message of the person's, until their next,
 * joined and put on that message when it ends. Does nothing unless asked for answers.
 */
class Answers {
  readonly #messages: HistoryMessage[];
  readonly #on: boolean;
  #parts: string[] | undefined;

  constructor(messages: HistoryMessage[], on: boolean) {
    this.#messages = messages;
    this.#on = on;
  }

  /** A kept message of the person's was just added: what the other side says next is its answer. */
  begin(): void {
    this.#parts = this.#on ? [] : undefined;
  }

  heard(text: string): void {
    this.#parts?.push(text);
  }

  /** The person spoke again, or the conversation ended: the answer goes on the message it follows. */
  end(): void {
    const last = this.#messages.at(-1);
    const a = this.#parts === undefined ? undefined : historyAnswer(this.#parts.join(" "));
    if (last !== undefined && a !== undefined) {
      this.#messages[this.#messages.length - 1] = { ...last, a };
    }
    this.#parts = undefined;
  }
}

/** The bytes an answer adds to its line: `,"a":` and the answer as JSON. */
function answerBytes(a: string): number {
  return new TextEncoder().encode(`,"a":${JSON.stringify(a)}`).length;
}

/**
 * The messages with the answers of the oldest left out until the body fits `MAX_HISTORY_BYTES`, ties in the order given: the person's words are never left out
 * for an answer, so a long export still goes, with answers on its recent part.
 */
function withinBody(from: SourceOrigin, messages: readonly HistoryMessage[]): HistoryMessage[] {
  const built = buildHistory(from, messages);
  let over = built === undefined ? 0 : new TextEncoder().encode(built.text).length - MAX_HISTORY_BYTES;
  if (over <= 0) {
    return [...messages];
  }
  const kept = [...messages];
  const order = kept.map((message, at) => ({ at, time: message.at })).sort((a, b) => a.time - b.time || a.at - b.at);
  for (const { at } of order) {
    const message = kept[at];
    if (over <= 0) {
      break;
    }
    if (message?.a === undefined) {
      continue;
    }
    over -= answerBytes(message.a);
    const { a: _, ...rest } = message;
    kept[at] = rest;
  }
  return kept;
}

/**
 * The deep import's body of a history file, made as the app makes one of an export (`historyOf` there): each of the person's messages with its time and the opening
 * of the other side's message before it, repeats and undated messages left out, sorted by time with ties in the order of the file. With `answers` (for a server
 * that said `history_replies`), each line also carries the other side's answer to it (`a`), the answers of the oldest left out first while the body would pass
 * its 16 MiB.
 */
export function historyOfFile(file: HistoryFile, options?: { readonly answers?: boolean }): FileHistory {
  const from = file.from ?? DEFAULT_ORIGIN;
  const said: HistoryMessage[] = [];
  const counts: Counts = { held: 0, undated: 0, repeats: 0, empty: 0, others: 0, replies: 0 };
  for (const [conversation, talk] of file.conversations.entries()) {
    said.push(...messagesOf(conversation, talk, counts, options?.answers === true));
  }
  const messages = options?.answers === true ? withinBody(from, said) : said;
  const built = buildHistory(from, messages);
  if (built === undefined) {
    return { text: "", from, messages: 0, conversations: 0, ...counts, bytes: 0, problem: messages.length === 0 ? "empty" : "malformed" };
  }
  const problem = historyProblem(built.text);
  return {
    text: built.text,
    from,
    messages: built.messages,
    conversations: built.conversations,
    ...counts,
    firstDay: dayOf(built.firstAt),
    lastDay: dayOf(built.lastAt),
    bytes: new TextEncoder().encode(built.text).length,
    ...(problem === undefined ? {} : { problem }),
  };
}
