// The import reader as the product runs it, without a store: a body cut in chunks, one call for each under the fixed instruction, a chunk the model
// ran out of room on read as two halves, each answer held to the product's checks and a fact already kept said again counted as the same. It is the
// product's own extraction code (`@sylo/loop/extract`) driven by whichever model it is handed, so a change to a prompt, the chunk size or a model
// setting is measured on what the product would do.

import { checkExtracted, dedupeAgainst, extractRequest, importChunks, type KeptFact, readExtractAnswer, splitChunk } from "@sylo/loop/extract";
import type { NoteSubject } from "@sylo/loop/store";
import type { Chat, ChatModel, Reply } from "./model.ts";

export interface ReadOptions {
  /** The person's own name, as the product tells the call when it holds it. */
  readonly personName?: string;
  /**
   * The writer's filing step (`MEPEDIA_WRITER=2`): the call carries the instruction that lets a fact name a subject it was told of, and the check takes
   * the listed names. Off (the default), the reading is the one every import has had.
   */
  readonly filing?: boolean;
  /** The most calls to make; the reading stops there and says so. */
  readonly maxCalls?: number;
}

/** A fact the reading kept. */
export type Kept = KeptFact & { readonly id: number };

export interface ReadReport {
  readonly facts: readonly Kept[];
  readonly chunks: number;
  readonly calls: number;
  /** Calls that came back with nothing usable and no sign the model ran out of room: an outage, a refusal, an empty reply. */
  readonly emptyCalls: number;
  /** Calls the model ran out of output room on; each is answered by reading its chunk as two halves. */
  readonly cutShort: number;
  /** Replies that were text but not the shape asked for, thrown away whole. */
  readonly unparsed: number;
  /** Pieces of a chunk that no call could answer, down to the smallest a chunk is halved to. */
  readonly unread: number;
  /** Why the empty calls were empty, by the status or finish reason the call ended with and the provider's message: so a dead model is a cause, not a count. */
  readonly failedWith: Readonly<Record<string, number>>;
  /** Facts the checks dropped, by why. */
  readonly dropped: Readonly<Record<string, number>>;
  /** Facts that said what one already kept said. */
  readonly same: number;
  readonly costUsd: number;
  readonly wallMs: number;
  /** Set when `maxCalls` ended the reading. */
  readonly stoppedAtCalls: boolean;
}

interface Tally {
  calls: number;
  emptyCalls: number;
  cutShort: number;
  unparsed: number;
  unread: number;
  same: number;
  costUsd: number;
  stopped: boolean;
  failedWith: Record<string, number>;
}

/** Reads `body` and returns what the product would keep from it. */
export async function readBody(body: string, model: ChatModel, options: ReadOptions = {}): Promise<ReadReport> {
  const started = Date.now();
  const chunked = importChunks(body);
  if (chunked.outcome !== "chunks") {
    throw new Error(`the body is refused: ${chunked.refused}`);
  }
  const held: Held = { known: [], names: new Map(), dropped: {} };
  const tally: Tally = { calls: 0, emptyCalls: 0, cutShort: 0, unparsed: 0, unread: 0, same: 0, costUsd: 0, stopped: false, failedWith: {} };
  for (const chunk of chunked.chunks) {
    const inUse = [...held.names.values()].sort((a, b) => b.n - a.n).map(({ name, kind }) => ({ name, kind }));
    for (const { piece, text } of await readPieces(chunk.text, model, inUse, options, tally)) {
      keep(piece, text, inUse, options, held, tally);
    }
  }
  const { stopped, ...counts } = tally;
  return { facts: held.known, chunks: chunked.chunks.length, ...counts, dropped: held.dropped, wallMs: Date.now() - started, stoppedAtCalls: stopped };
}

interface Held {
  readonly known: Kept[];
  readonly names: Map<string, NoteSubject & { n: number }>;
  readonly dropped: Record<string, number>;
}

/** Counts why a call said nothing: its status or finish reason and the provider's message. */
function failedBecause(tally: Tally, reply: Reply): void {
  const cause = `${reply.ended ?? "empty"}${reply.detail === undefined ? "" : `: ${reply.detail}`}`;
  tally.failedWith[cause] = (tally.failedWith[cause] ?? 0) + 1;
}

/** One chunk's replies: the chunk whole, or, where the model ran out of room, its halves and theirs. */
async function readPieces(
  chunk: string,
  model: ChatModel,
  inUse: readonly NoteSubject[],
  options: ReadOptions,
  tally: Tally,
): Promise<{ piece: string; text: string }[]> {
  const replies: { piece: string; text: string }[] = [];
  for (const pieces = [chunk]; pieces.length > 0; ) {
    const piece = pieces.shift() ?? "";
    if (options.maxCalls !== undefined && tally.calls >= options.maxCalls) {
      tally.stopped = true;
      tally.unread += 1;
      continue;
    }
    const reply = await ask(model, extractRequest(piece, inUse, options.personName, options.filing === true), tally);
    if (reply.text !== undefined) {
      replies.push({ piece, text: reply.text });
    } else if (reply.answered === true) {
      tally.cutShort += 1;
      const halves = splitChunk(piece);
      tally.unread += halves === undefined ? 1 : 0;
      pieces.unshift(...(halves ?? []).filter((half) => half.trim() !== ""));
    } else {
      tally.emptyCalls += 1;
      tally.unread += 1;
      failedBecause(tally, reply);
    }
  }
  return replies;
}

/** One piece's reply read, checked against the piece's own words and set against what is already kept. */
function keep(piece: string, text: string, inUse: readonly NoteSubject[], options: ReadOptions, held: Held, tally: Tally): void {
  const answer = readExtractAnswer(text);
  if (answer === undefined) {
    tally.unparsed += 1;
    return;
  }
  const checked = checkExtracted(answer.facts, piece, {
    leaveOut: [],
    ...(options.filing === true ? { names: inUse } : {}),
    ...(options.personName === undefined ? {} : { personName: options.personName }),
  });
  for (const [why, count] of Object.entries(checked.dropped)) {
    held.dropped[why] = (held.dropped[why] ?? 0) + count;
  }
  const deduped = dedupeAgainst(checked.kept, held.known);
  tally.same += deduped.reinforce.length + deduped.merged.length;
  for (const fact of deduped.fresh) {
    held.known.push({ ...fact, id: held.known.length + 1 });
    for (const subject of fact.about) {
      const key = `${subject.kind}:${subject.name.toLowerCase()}`;
      const named = held.names.get(key) ?? { name: subject.name, kind: subject.kind, n: 0 };
      held.names.set(key, { ...named, n: named.n + 1 });
    }
  }
}

async function ask(model: ChatModel, request: Chat, tally: Tally): Promise<Reply> {
  const reply = await model(request);
  tally.calls += 1;
  tally.costUsd += reply.costUsd;
  return reply;
}
