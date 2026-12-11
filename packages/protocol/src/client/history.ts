// A deep import's body, the pure side the app and the server share (docs/specs/client-protocol/changes/history_import.md): the person's dated words in
// the order they were said, which the server replays day by day through the night pass. Nothing here holds a session, and nothing here reads a clock or
// the device's time zone: the server finds each message's local day itself.
//
// The body is text of lines. Line 1 is the header, `{"history":1,"from":"chatgpt","messages":N,"conversations":M}`; each line after it is one message,
// `{"c":<conversation 0..M-1>,"at":<ms epoch>,"t":"<words>","r":"<the reply it answers>"?,"a":"<the other side's answer to it>"?}`, sorted by `at` ascending,
// ties in the order of the export. `a` (changes/history_replies.md) is sent only to a server that said `history_replies`; an older server refuses the body for it.

import { parseStrictJson } from "../json.ts";
import { type SourceOrigin, sourceOrigins } from "./frames.ts";

/** The body's version, the header's `history`. */
export const HISTORY_FORMAT = 1;
/** The longest a message's words are, in code points: what the night pass reads of one message. */
export const HISTORY_MESSAGE_POINTS = 4000;
/** The longest the reply a message answers is, in code points. */
export const HISTORY_REPLY_POINTS = 200;
/** The longest the other side's answer to a message is, in code points (`a`, capability `history_replies`). */
export const HISTORY_ANSWER_POINTS = 4000;
/** The most messages a body holds: no two lines are shorter than their braces, so 16 MiB cannot hold more, and the progress counts stop here. */
export const MAX_HISTORY_MESSAGES = 4_000_000;
/** The latest `at` a line may carry: the last millisecond a JavaScript date has. */
export const MAX_HISTORY_AT = 8_640_000_000_000_000;

/** The header: the first line of a body. */
export interface HistoryHeader {
  readonly history: typeof HISTORY_FORMAT;
  /** Where the export came from: the origin of rule 359, as the app classified it. */
  readonly from: SourceOrigin;
  /** How many message lines follow. */
  readonly messages: number;
  /** How many different conversations the lines belong to: each `c` is below it, and every one from 0 is used. */
  readonly conversations: number;
}

/** One message of the person's. */
export interface HistoryLine {
  /** The conversation's index in the body, 0 to `conversations - 1`. */
  readonly c: number;
  /** When it was said, in milliseconds since the epoch. */
  readonly at: number;
  /** The person's words: 1 to `HISTORY_MESSAGE_POINTS` code points, code fences removed and white space folded. */
  readonly t: string;
  /** The message of the other side it follows, cut to `HISTORY_REPLY_POINTS` code points, when it follows one. */
  readonly r?: string;
  /** The other side's answer that follows the person's message, folded as `t` is and cut to `HISTORY_ANSWER_POINTS` (capability `history_replies`). */
  readonly a?: string;
}

/** Why a body is turned away, whole: never cut, never repaired. */
export type HistoryRefusal = "empty" | "malformed" | "header" | "line" | "range" | "order" | "counts";

export type ParsedHistory =
  | { readonly ok: true; readonly header: HistoryHeader; readonly lines: readonly HistoryLine[] }
  | { readonly ok: false; readonly code: HistoryRefusal };

const FENCE = /```[\s\S]*?(?:```|$)/gu;

/**
 * A message's words as the body carries them: code fences removed (a fence that never closes runs to the end), white space folded to single spaces and
 * trimmed, and cut to `HISTORY_MESSAGE_POINTS` code points. Undefined when nothing is left, and the message is dropped.
 */
export function historyWords(text: string): string | undefined {
  const folded = text.replace(FENCE, " ").replace(/\s+/gu, " ").trim();
  const cut = cutPoints(folded, HISTORY_MESSAGE_POINTS);
  return cut === "" ? undefined : cut;
}

/** The other side's answer to a message as the body carries it: folded as `historyWords` is and cut to `HISTORY_ANSWER_POINTS` code points. Undefined when nothing is left. */
export function historyAnswer(text: string): string | undefined {
  const folded = text.replace(FENCE, " ").replace(/\s+/gu, " ").trim();
  const cut = cutPoints(folded, HISTORY_ANSWER_POINTS);
  return cut === "" ? undefined : cut;
}

/** The reply a message answers as the body carries it: folded as `historyWords` is and cut to `HISTORY_REPLY_POINTS` code points. Undefined when nothing is left. */
export function historyReply(text: string): string | undefined {
  const folded = text.replace(FENCE, " ").replace(/\s+/gu, " ").trim();
  const cut = cutPoints(folded, HISTORY_REPLY_POINTS);
  return cut === "" ? undefined : cut;
}

function cutPoints(text: string, limit: number): string {
  let at = 0;
  for (let points = 0; points < limit; points += 1) {
    if (at >= text.length) {
      return text;
    }
    const code = text.charCodeAt(at);
    at += code >= 0xd800 && code <= 0xdbff && at + 1 < text.length ? 2 : 1;
  }
  return text.slice(0, at);
}

/** What the app has of one message: `conversation` is any key that is the same for the messages of one conversation. */
export interface HistoryMessage {
  readonly conversation: string | number;
  readonly at: number;
  readonly t: string;
  readonly r?: string;
  readonly a?: string;
}

export interface BuiltHistory {
  /** The body, ready for `splitHistory`. */
  readonly text: string;
  readonly messages: number;
  readonly conversations: number;
  /** The first and the last message's `at`. */
  readonly firstAt: number;
  readonly lastAt: number;
}

/**
 * The body of `messages` (already made right by `historyWords` and `historyReply`): sorted by `at` ascending, ties in the order given, the conversations
 * numbered from 0 in the order of their first message. Undefined when there is nothing to send, or a message is not as the format holds it.
 */
export function buildHistory(from: SourceOrigin, messages: readonly HistoryMessage[]): BuiltHistory | undefined {
  if (messages.length === 0 || messages.length > MAX_HISTORY_MESSAGES) {
    return undefined;
  }
  const sorted = messages.map((message, order) => ({ message, order })).sort((a, b) => a.message.at - b.message.at || a.order - b.order);
  const numbers = new Map<string | number, number>();
  const rows: string[] = [];
  for (const { message } of sorted) {
    if (!validMessage(message)) {
      return undefined;
    }
    let c = numbers.get(message.conversation);
    if (c === undefined) {
      c = numbers.size;
      numbers.set(message.conversation, c);
    }
    rows.push(
      JSON.stringify({
        c,
        at: message.at,
        t: message.t,
        ...(message.r === undefined ? {} : { r: message.r }),
        ...(message.a === undefined ? {} : { a: message.a }),
      }),
    );
  }
  const header: HistoryHeader = { history: HISTORY_FORMAT, from, messages: rows.length, conversations: numbers.size };
  return {
    text: `${JSON.stringify(header)}\n${rows.join("\n")}\n`,
    messages: rows.length,
    conversations: numbers.size,
    firstAt: sorted[0]?.message.at ?? 0,
    lastAt: sorted[sorted.length - 1]?.message.at ?? 0,
  };
}

function pointsIn(text: string): number {
  let points = 0;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code >= 0xd800 && code <= 0xdbff && at + 1 < text.length) {
      at += 1;
    }
    points += 1;
  }
  return points;
}

function validWords(text: unknown, limit: number): text is string {
  return typeof text === "string" && text.isWellFormed() && text.trim() !== "" && pointsIn(text) <= limit;
}

function validMessage(message: HistoryMessage): boolean {
  return (
    Number.isSafeInteger(message.at) &&
    message.at >= 0 &&
    message.at <= MAX_HISTORY_AT &&
    validWords(message.t, HISTORY_MESSAGE_POINTS) &&
    (message.r === undefined || validWords(message.r, HISTORY_REPLY_POINTS)) &&
    (message.a === undefined || validWords(message.a, HISTORY_ANSWER_POINTS))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(value);
  return required.every((key) => key in value) && keys.every((key) => required.includes(key) || optional.includes(key));
}

function parseHeader(line: string): HistoryHeader | undefined {
  const parsed = parseStrictJson(line);
  if (!parsed.ok || !isRecord(parsed.value) || !sameKeys(parsed.value, ["history", "from", "messages", "conversations"])) {
    return undefined;
  }
  const { history, from, messages, conversations } = parsed.value;
  if (
    history !== HISTORY_FORMAT ||
    typeof from !== "string" ||
    !(sourceOrigins as readonly string[]).includes(from) ||
    !Number.isSafeInteger(messages) ||
    !Number.isSafeInteger(conversations)
  ) {
    return undefined;
  }
  const counted = messages as number;
  const talks = conversations as number;
  return counted >= 1 && counted <= MAX_HISTORY_MESSAGES && talks >= 1 && talks <= counted
    ? { history: HISTORY_FORMAT, from: from as SourceOrigin, messages: counted, conversations: talks }
    : undefined;
}

function parseLine(line: string): HistoryLine | undefined {
  const parsed = parseStrictJson(line);
  if (!parsed.ok || !isRecord(parsed.value) || !sameKeys(parsed.value, ["c", "at", "t"], ["r", "a"])) {
    return undefined;
  }
  const { c, at, t, r, a } = parsed.value;
  if (
    !Number.isSafeInteger(c) ||
    !Number.isSafeInteger(at) ||
    typeof t !== "string" ||
    (r !== undefined && typeof r !== "string") ||
    (a !== undefined && typeof a !== "string")
  ) {
    return undefined;
  }
  return { c: c as number, at: at as number, t, ...(r === undefined ? {} : { r }), ...(a === undefined ? {} : { a }) };
}

/**
 * Reads a body, whole or not at all. Refused: text that is empty or not well-formed, a header that is not exactly line 1's, a line that does not parse or holds
 * more or less than its members, a conversation past the header's, a time out of range, words that are empty or past their limits (`range`), a time earlier
 * than the line before (`order`), and a count the header gives that is not what the lines hold (`counts`: messages, or conversations with no line, or a line
 * after the last the header counts). A body is never cut to fit and never repaired. A final line end is allowed; no blank line is.
 */
export function parseHistory(text: string): ParsedHistory {
  if (text.trim() === "") {
    return { ok: false, code: "empty" };
  }
  if (!text.isWellFormed()) {
    return { ok: false, code: "malformed" };
  }
  const rows = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const header = parseHeader(rows[0] ?? "");
  if (header === undefined) {
    return { ok: false, code: "header" };
  }
  if (rows.length - 1 !== header.messages) {
    return { ok: false, code: "counts" };
  }
  const lines: HistoryLine[] = [];
  const seen = new Set<number>();
  let last = 0;
  for (const row of rows.slice(1)) {
    const line = parseLine(row);
    if (line === undefined) {
      return { ok: false, code: "line" };
    }
    if (line.c < 0 || line.c >= header.conversations || !validMessage({ conversation: line.c, ...line })) {
      return { ok: false, code: "range" };
    }
    if (line.at < last) {
      return { ok: false, code: "order" };
    }
    last = line.at;
    seen.add(line.c);
    lines.push(line);
  }
  return seen.size === header.conversations ? { ok: true, header, lines } : { ok: false, code: "counts" };
}

/** What a history is expected to cost and take, from its message count alone: the dry-run card shows it before Start, and the server sizes the import's allowance from it. */
export interface HistoryEstimate {
  /** The page writer's pages: one for about every 90 messages, 1 to 400. */
  readonly pages: number;
  readonly factsUsd: number;
  readonly pagesUsd: number;
  /** Everything: the facts, the pages and 0.02 for the tidy between them. */
  readonly usd: number;
  /** About how long the whole takes, in minutes. */
  readonly minutes: number;
}

/** The measured rates (docs/specs/client-protocol/changes/history_import.md): 0.0002 USD a message, 0.06 USD a page, 0.02 USD to tidy, 0.35 s a message and 0.1 min a page. */
export function historyEstimate(messages: number): HistoryEstimate {
  const count = Math.max(0, Math.floor(messages));
  const pages = Math.min(400, Math.max(1, Math.round(count / 90)));
  const factsUsd = 0.0002 * count;
  const pagesUsd = 0.06 * pages;
  return { pages, factsUsd, pagesUsd, usd: factsUsd + pagesUsd + 0.02, minutes: Math.ceil((count * 0.35) / 60 + pages * 0.1) };
}
