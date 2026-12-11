/**
 * The person's own words for a message source whose facts carry no quote. A fact your Sylo keeps in a turn with `sylo note add` cites the message
 * it answers and no quote (the sweep and an import are the ones that write one), so a Sources row for it would have no words to be titled by.
 * The message itself holds them, and this device can read it from the conversation (`messages_around` for the one message): this is which
 * messages are worth reading, and which words may then stand in. Plain functions, so every rule is checked here without a screen.
 *
 * The rules, each a way to show nothing rather than something wrong:
 * - only a message source that stands (a deleted one's words are gone, and the source says so);
 * - only when every fact resting on it is known on this device and none of them is sensitive: the message may state a sensitive fact, and a
 *   sensitive fact's words stay hidden until the person shows them;
 * - only the person's own message, and its own words (a reply's quote lines are another message's);
 * - a fact's own quote always wins; these words only stand where there is none.
 */
import type { AroundMessage, ListedSource } from "@sylo/protocol/client/frames";

import type { AroundReader } from "../../chat/open-message-reader";
import { plainText, splitReply } from "../../chat/reply";

import type { NotedLine } from "../noted/source";
import { factsOfSource } from "./view";

/** The most messages one screen reads, newest source first: a screen with more shows the rest as it did before. */
export const MAX_MESSAGE_READS = 24;

/** One message to read: the source it is, and where it sits. */
export type MessageAsk = { readonly source: string; readonly seq: number; readonly thread?: string };

/**
 * The message a kept source stands on, or undefined for any other source: a message source's own, or the message that started a task, for a
 * conversation with a title (a run that read or wrote a sensitive fact has none, rule 787). A stretch of a conversation is no one message.
 */
export function askOf(source: ListedSource): MessageAsk | undefined {
  const anchor = source.anchor;
  const stands = source.kind === "message" || (source.kind === "conversation" && source.title !== undefined);
  if (!stands || source.state === "deleted" || anchor === undefined || !("seq" in anchor)) return undefined;
  return { source: source.source, seq: anchor.seq, ...("thread" in anchor && anchor.thread !== undefined ? { thread: anchor.thread } : {}) };
}

/**
 * Whether a source's message may stand in its row: at least one fact rests on it, every one of them is held in `lines` (a list read to its end,
 * else some may be missing) and none is sensitive.
 */
export function wordsMayTitle(source: ListedSource, lines: readonly NotedLine[], universe?: Universe): boolean {
  const facts = factsOfSource(lines, source.source);
  const own = facts.length > 0 && facts.length >= source.facts && facts.every((line) => line.sensitive !== true);
  // the message that started a task is the very message a fact of the turn may rest on, marked sensitive: the ask is shown only where the list is
  // known whole and the message's own source, if it has one, may stand
  return own && (source.kind !== "conversation" || startingMessageMayStand(source, lines, universe));
}

/** The sources a screen knows, and whether that is all of them: a source not among them cannot be told not to be sensitive. */
export type Universe = { readonly sources: readonly ListedSource[]; readonly complete: boolean };

function startingMessageMayStand(task: ListedSource, lines: readonly NotedLine[], universe: Universe | undefined): boolean {
  const ask = askOf(task);
  if (ask === undefined || universe === undefined || !universe.complete) return false;
  return universe.sources
    .filter(
      (each) =>
        each.kind === "message" &&
        each.anchor !== undefined &&
        "seq" in each.anchor &&
        each.anchor.seq === ask.seq &&
        ("thread" in each.anchor ? each.anchor.thread : undefined) === ask.thread,
    )
    .every((message) => wordsMayTitle(message, lines));
}

/** The messages worth reading for these sources, in their order: no quote of a fact, words that may stand, not read yet, and no more than the screen's share. */
export function messagesToRead(
  sources: readonly ListedSource[],
  lines: readonly NotedLine[],
  quotes: ReadonlyMap<string, string>,
  tried: ReadonlySet<string>,
  universe?: Universe,
): MessageAsk[] {
  const asks: MessageAsk[] = [];
  let used = tried.size;
  for (const source of sources) {
    if (used >= MAX_MESSAGE_READS) break;
    const ask = askOf(source);
    if (ask === undefined || quotes.has(source.source) || tried.has(source.source) || !wordsMayTitle(source, lines, universe)) continue;
    asks.push(ask);
    used += 1;
  }
  return asks;
}

/** The person's own words in the message `seq` of a page read around it, or undefined: not there, not the person's, or no words of its own. */
export function wordsOfMessage(messages: readonly AroundMessage[], seq: number): string | undefined {
  const message = messages.find((each) => each.seq === seq);
  if (message === undefined || message.from !== "person") return undefined;
  const words = plainText(splitReply(message.text).body).replace(/\s+/g, " ").trim();
  return words === "" ? undefined : words;
}

/** Reads one message alone (no neighbours), and gives its own words, or null where there are none to be had: gone, not answered, or wordless. */
export async function readMessage(ask: MessageAsk, around: AroundReader): Promise<string | null> {
  const answer = await around({ seq: ask.seq, ...(ask.thread === undefined ? {} : { thread: ask.thread }) }, 0).answer;
  return answer.outcome === "answered" ? (wordsOfMessage(answer.page.messages, ask.seq) ?? null) : null;
}

/** The quotes the rows are titled by: the facts' own, and the message's words where a source has none and they may stand (`read`: source to words). */
export function withMessageWords(
  quotes: ReadonlyMap<string, string>,
  sources: readonly ListedSource[],
  lines: readonly NotedLine[],
  read: ReadonlyMap<string, string>,
  universe?: Universe,
): ReadonlyMap<string, string> {
  if (read.size === 0) return quotes;
  const merged = new Map(quotes);
  for (const source of sources) {
    const words = read.get(source.source);
    if (words !== undefined && !merged.has(source.source) && askOf(source) !== undefined && wordsMayTitle(source, lines, universe))
      merged.set(source.source, words);
  }
  return merged;
}
