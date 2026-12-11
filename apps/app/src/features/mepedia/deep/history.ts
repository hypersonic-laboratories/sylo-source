/**
 * What goes to your Sylo of a full export: the person's whole history, every message with the day it was said, so it can be read day by day, oldest
 * first, the way the night reads a day. Nothing is cut by size, age or look: a history that is too large to send says so (`too_big`) instead.
 *
 *   const built = historyOf(takens, "chatgpt");   // { text, messages, conversations, from, to, ... }
 *
 * The body is the protocol's (client/history, whose `parseHistory` reads it back): a header line, then one JSON line for each message, oldest first.
 *
 * - A message is what the person wrote, with the code fences taken out and white space folded, at most 4,000 code points. The reply it answers (the
 *   other side's message before it) goes with it, cut to 200 code points: context to read the message by, never a thing the person said.
 * - Asked for `answers` (a Sylo that said `history_replies`), a message also carries the other side's answer to it (`a`), folded as the message is and cut
 *   to 4,000 code points; past 16 MiB the answers of the oldest messages are left out first, and never a message of the person's for one. Not asked, the
 *   body is the one sent before answers were read.
 * - A message with no time takes its conversation's, else the one before it in the conversation; a message with none of these is left out and counted.
 *   A message that repeats an earlier one of its conversation exactly is left out and counted.
 * - The service's own notes about the person (Claude's memory, Muse's notes) are one more conversation, each line a message, dated at the last message.
 * - Nothing here is sent or shown: the caller shows the counts first.
 */

import { MAX_HISTORY_BYTES, type SourceOrigin } from "@sylo/protocol/client/frames";
import { buildHistory, type HistoryMessage, historyAnswer, historyReply, historyWords } from "@sylo/protocol/client/history";

import { noteLines } from "./bundle";
import type { Taken } from "./formats";

/** The most UTF-8 bytes of a body that can be sent (the protocol's `MAX_HISTORY_BYTES`, re-exported where the screen asks). */
export { MAX_HISTORY_BYTES } from "@sylo/protocol/client/frames";
export { historyEstimate } from "@sylo/protocol/client/history";

export type History = {
  /** What is sent: the header and a line for each message. Empty when the export held nothing the person wrote. */
  readonly text: string;
  /** Messages in `text`. */
  readonly messages: number;
  readonly conversations: number;
  /** Lines of the service's own notes about the person in `text` (counted in `messages`, in a conversation of their own). */
  readonly memoryLines: number;
  /** The person's messages the export held, before any were left out. */
  readonly held: number;
  /** Left out: no time that could be told, and exact repeats. */
  readonly undated: number;
  readonly repeats: number;
  /** The days (YYYY-MM-DD, UTC) of the first and last message; none when there are no messages. */
  readonly from?: string;
  readonly to?: string;
  /** UTF-8 bytes of `text`; over `MAX_HISTORY_BYTES` it can't be sent. */
  readonly bytes: number;
  /** Asked for answers: the messages in `text` that carry the other side's answer. */
  readonly answers?: number;
};

/** The heading line a pack puts above a note (`=== MEMORY.md ===`): the note's name, which goes before each of its lines so a line still says what it is about. */
const NOTE_HEAD = /^={3}\s*(.*?)\s*={3}$/u;

const day = (at: number): string => new Date(at).toISOString().slice(0, 10);

const NOTHING: History = { text: "", messages: 0, conversations: 0, memoryLines: 0, held: 0, undated: 0, repeats: 0, bytes: 0 };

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
  const kept = [...messages];
  if (over <= 0) return kept;
  const order = kept.map((message, at) => ({ at, time: message.at })).sort((a, b) => a.time - b.time || a.at - b.at);
  for (const { at } of order) {
    if (over <= 0) break;
    const message = kept[at];
    if (message?.a === undefined) continue;
    over -= answerBytes(message.a);
    const { a: _, ...rest } = message;
    kept[at] = rest;
  }
  return kept;
}

export function historyOf(takens: readonly Taken[], origin: SourceOrigin, now: number = Date.now(), options?: { readonly answers?: boolean }): History {
  const withAnswers = options?.answers === true;
  const messages: HistoryMessage[] = [];
  let held = 0;
  let undated = 0;
  let repeats = 0;
  const notes: string[] = [];
  let talks = 0;
  for (const each of takens) {
    held += each.messages;
    for (const note of each.memory) notes.push(note);
    for (const talk of each.talks) {
      const conversation = talks;
      talks += 1;
      const seen = new Set<string>();
      let before: number | undefined;
      for (const said of talk.said) {
        const t = historyWords(said.text);
        if (t === undefined) continue;
        const at = said.at ?? talk.at ?? before;
        if (at === undefined) {
          undated += 1;
          continue;
        }
        before = at;
        if (seen.has(t)) {
          repeats += 1;
          continue;
        }
        seen.add(t);
        const r = said.reply === undefined ? undefined : historyReply(said.reply);
        const a = withAnswers && said.answer !== undefined ? historyAnswer(said.answer) : undefined;
        messages.push({ conversation, at, t, ...(r === undefined ? {} : { r }), ...(a === undefined ? {} : { a }) });
      }
    }
  }
  // the service's own notes: one conversation, dated at the last message (an export of notes alone: at `now`, the day it is brought in)
  const last = messages.reduce((latest, message) => Math.max(latest, message.at), messages.length === 0 ? now : 0);
  let memoryLines = 0;
  const seenNotes = new Set<string>();
  for (const note of notes) {
    let label: string | undefined;
    for (const raw of note.split(/\r?\n/u)) {
      const head = NOTE_HEAD.exec(raw.trim());
      if (head !== null) {
        label = head[1] === "" ? undefined : head[1];
        continue;
      }
      // one saying a line: bullets, numbers and headings are the note's shape, not what it says
      for (const line of noteLines(raw).lines) {
        const t = historyWords(label === undefined ? line : `${label}: ${line}`);
        if (t === undefined || seenNotes.has(t)) continue;
        seenNotes.add(t);
        messages.push({ conversation: "notes", at: last, t });
        memoryLines += 1;
      }
    }
  }
  const sent = withAnswers ? withinBody(origin, messages) : messages;
  const built = buildHistory(origin, sent);
  const answered = withAnswers ? { answers: sent.filter((message) => message.a !== undefined).length } : {};
  if (built === undefined) return { ...NOTHING, held, undated, repeats, ...answered };
  return {
    text: built.text,
    messages: built.messages,
    conversations: built.conversations,
    memoryLines,
    held,
    undated,
    repeats,
    from: day(built.firstAt),
    to: day(built.lastAt),
    bytes: new TextEncoder().encode(built.text).length,
    ...answered,
  };
}
