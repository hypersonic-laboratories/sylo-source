// Searching the conversation (client protocol, rules 509 to 517): a device asks for the messages that hold a query's words, and this reads the
// transcript newest first, every thread at once, and answers on that connection alone with up to 30 hits, each with an excerpt around the
// words. A sealed Sylo's messages are sealed at rest: they are opened here only while it holds a session's keys, a batch at a time, compared,
// and let go with the answer. This search keeps no index of its own and nothing is remembered of it (the model's search over meaning, in
// memory-index-desk.ts, is a separate index of sealed vectors): the query and
// the excerpts are the person's words and go to the connection that asked, never to a log, the record or an error. What is logged holds counts
// and codes.
import { recordedWords } from "@sylo/loop/person-record";
import type { Committed, Older, TranscriptStore } from "@sylo/loop/store";
import {
  MAX_SEARCH_HITS,
  MAX_SEARCH_MARKS,
  type MessagesSearchFrame,
  type SearchHit,
  type SearchPageFrame,
  type ServerFrame,
  searchHitSchema,
} from "@sylo/protocol/client/frames";
import { findIn, searchTerms, searchWords } from "@sylo/protocol/client/search";
import { type Log, logEvent } from "./log.ts";
import type { Allowances } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** The most messages one search looks at (rule 511): past them the page says where to go on from. */
export const MAX_SEARCH_LOOK = 2000;
/** How many messages are read from storage at a time, so a search that fills its page early opens no more than it must. */
export const SEARCH_BATCH = 200;

export interface MessagesSearchHost {
  /** Where events go: Workers Logs, and your Sylo's record. Workers Logs alone when absent. */
  readonly log?: Log;
  readonly transcript: Pick<TranscriptStore, "older">;
  readonly now: () => number;
  /** Whether messages can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** The minute's lists, counted with the notes', the pages' and the messages around one (rule 514). */
  readonly allowances: Allowances;
}

/** What a search found: its hits, newest first, where it could go on from, and how many messages it looked at. */
export interface Searched {
  readonly hits: SearchHit[];
  readonly next?: number;
  readonly looked: number;
}

/**
 * The messages below `before`, or from the newest, that hold every one of `terms` (rules 510 and 511): read newest first, a batch at a time,
 * until the page is full or `MAX_SEARCH_LOOK` messages were looked at. `next` is where a search goes on from when there is more to look at: the
 * last hit's `seq` when the page filled, or the lowest `seq` looked at when the bound was met.
 */
export async function search(transcript: Pick<TranscriptStore, "older">, terms: readonly string[], before: number | undefined): Promise<Searched> {
  const hits: SearchHit[] = [];
  if (terms.length === 0) {
    return { hits, looked: 0 };
  }
  let looked = 0;
  let cursor = before;
  while (looked < MAX_SEARCH_LOOK) {
    const read = await transcript.older(cursor, Math.min(SEARCH_BATCH, MAX_SEARCH_LOOK - looked));
    looked += read.looked;
    const full = collect(read, terms, hits);
    if (full !== undefined) {
      return { hits, looked, ...(full.below ? { next: full.seq } : {}) };
    }
    if (!read.more || read.lowest === undefined) {
      return { hits, looked };
    }
    cursor = read.lowest;
  }
  return { hits, looked, ...(cursor === undefined ? {} : { next: cursor }) };
}

/**
 * Adds the hits of one batch to `hits`, until the page is full: then the `seq` of the hit that filled it, and whether the transcript holds
 * messages below it, read or not.
 */
function collect(read: Older, terms: readonly string[], hits: SearchHit[]): { readonly seq: number; readonly below: boolean } | undefined {
  for (const [index, message] of read.messages.entries()) {
    const hit = hitOf(message, terms);
    if (hit === undefined) {
      continue;
    }
    hits.push(hit);
    if (hits.length === MAX_SEARCH_HITS) {
      return { seq: message.seq, below: index < read.messages.length - 1 || read.more || (read.lowest ?? message.seq) < message.seq };
    }
  }
  return undefined;
}

/** A message as a hit (rules 512 and 513), when its words hold every term and the hit is one every client takes. */
function hitOf(message: Committed, terms: readonly string[]): SearchHit | undefined {
  const found = findIn(searchWords(recordedWords(message).toWellFormed()), terms, { marks: MAX_SEARCH_MARKS });
  if (found === undefined) {
    return undefined;
  }
  const hit: SearchHit = {
    seq: message.seq,
    at: message.at,
    from: message.from,
    ...(message.thread === undefined ? {} : { thread: message.thread }),
    excerpt: found.excerpt,
    marks: found.marks.map(([start, end]) => [start, end]),
  };
  return searchHitSchema.safeParse(hit).success ? hit : undefined;
}

export class MessagesSearchDesk {
  readonly #host: MessagesSearchHost;
  readonly #log: Log;

  constructor(host: MessagesSearchHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * A device searches the conversation (rule 509): answered on its connection alone. A sealed Sylo without keys reads nothing and says so,
   * and past the minute's lists nothing is read either (rule 514).
   */
  async search(socket: WebSocket, frame: MessagesSearchFrame): Promise<void> {
    const refuse = (code: string): void => {
      this.#log("messages.search", { code });
      this.#host.sendTo(socket, { type: "search_page", requestId: frame.requestId, hits: [], code });
    };
    if (!this.#host.ready()) {
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    if (!this.#host.allowances.lists.take(this.#host.now())) {
      refuse("busy");
      return;
    }
    let found: Searched;
    try {
      found = await search(this.#host.transcript, searchTerms(frame.query), frame.before);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    const page: SearchPageFrame = {
      type: "search_page",
      requestId: frame.requestId,
      hits: found.hits,
      ...(found.next === undefined ? {} : { next: found.next }),
    };
    this.#log("messages.search", { hits: page.hits.length, looked: found.looked, more: found.next !== undefined });
    this.#host.sendTo(socket, page);
  }
}
