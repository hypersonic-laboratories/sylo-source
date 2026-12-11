// The search of the person's notes and earlier chats, built from the pieces the edge's memory index desk (`apps/edge/src/memory-index-desk.ts`) is built from, so
// it differs from the desk only in where the payloads live (in memory here, sealed rows in a Durable Object there) and in having no clock seam or day cap.
// What a payload is (`partsOf`, `termsOf`, `quantize`), how a scan ranks (`Scan`), how the notes are merged (`mergeNoteHits`, `rankedByQuery`) and how the
// chats' newer version goes first (`withRecency`) are the desk's own imports from `@sylo/loop/memory-index`; the note text embedded, the excerpt shown and the
// limits come from the desk module itself. Only the steps of `#searchNotes`, `#searchChats` and `#rangeFill` are written out again, since they are methods of a
// class that needs a workerd storage; keep them in step with it.
import type { ChatMatch, DateRange, MemoryMatches, MemorySearch, Note } from "@sylo/cli/context";
import { rankedByQuery } from "@sylo/cli/note-search";
import type { JournalItem, PeriodRecord } from "@sylo/loop/journal-items-store";
import { type JournalPolicy, type JournalRank, type JournalReadSource, type JournalRef, searchJournal } from "@sylo/loop/journal-reads";
import { touchedAt } from "@sylo/loop/lately";
import { cosine, mergeNoteHits, type Payload, partsOf, quantize, queryPartOf, type Ranked, Scan, termsOf, withRecency } from "@sylo/loop/memory-index";
import type { Embedder } from "../ingest-eval/model.ts";
import { desk } from "./edge.ts";

const { excerptOf, noteText } = desk;

export interface Said {
  readonly seq: number;
  readonly at: number;
  readonly from: "person" | "sylo";
  readonly text: string;
  /** Set for a post of a background task or a routine's run, which the history reads as a task's note and not as your Sylo's own reply. */
  readonly runId?: string;
}

/** A message has at most this many rows (`PARTS_PER_MESSAGE` in `apps/edge/src/memory-index-store.ts`), so a row's key is its seq and its part together. */
const PARTS_PER_MESSAGE = 4;

function howFound(hit: Ranked<unknown>): "meaning" | "words" | "both" {
  if (hit.byMeaning && hit.byWords) {
    return "both";
  }
  return hit.byMeaning ? "meaning" : "words";
}

/** Whether a note was said in the days of the range (the desk's `saidIn`): by its day when it has one, else by when it was kept. */
function saidIn(note: Note, range: DateRange): boolean {
  if (note.day === undefined) {
    return note.at >= range.fromAt && note.at < range.beforeAt;
  }
  return (range.from === undefined || note.day >= range.from) && (range.to === undefined || note.day <= range.to);
}

function saidDay(note: Note): string {
  return note.day ?? new Date(note.at).toISOString().slice(0, 10);
}

/** A provider that answers 5xx or drops a call is asked again a few times, as the edge asks again, before the search fails. */
export async function retried(embed: Embedder, texts: readonly string[]): Promise<Awaited<ReturnType<Embedder>>> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await embed(texts);
    } catch (error) {
      if (attempt >= 3) {
        throw error;
      }
      await new Promise((done) => setTimeout(done, 1000 * 2 ** attempt));
    }
  }
}

/** What the Journal's part of a search reads: the items and summaries (embedded like any other row), the reads' source over them, and who is asking. */
export interface JournalInputs {
  readonly source: JournalReadSource;
  readonly policy: JournalPolicy;
  readonly items: readonly JournalItem[];
  readonly periods: readonly PeriodRecord[];
}

/** The words of an item as the memory index embeds them (`journalItemText` in `apps/edge/src/sylo.ts`): its label, its ask and what came of it. */
export function itemWords(item: Pick<JournalItem, "label" | "ask" | "done">): string {
  return `${item.label === undefined ? "" : `${item.label}: `}${item.ask}${item.done === undefined ? "" : ` ${item.done}`}`;
}

/** The words of a summary as the index embeds them (`periodWords`): the headline, the bullets and what is still open. */
export function periodText(summary: Pick<PeriodRecord, "headline" | "bullets" | "stillOpen">): string {
  return [summary.headline, ...summary.bullets, ...summary.stillOpen].join(". ");
}

const rowOf = (ref: JournalRef): string => (ref.kind === "item" ? `item:${ref.seq}` : `${ref.period}:${ref.key}`);

function refOfRow(row: string): JournalRef {
  const [kind = "", key = ""] = [row.slice(0, row.indexOf(":")), row.slice(row.indexOf(":") + 1)];
  return kind === "item" ? { kind: "item", seq: Number(key) } : { kind: "period", period: kind as "day" | "week" | "month" | "year", key };
}

export interface MemoryInputs {
  readonly messages: readonly Said[];
  readonly notes: readonly Note[];
  readonly embed: Embedder;
  /** The Journal, when the run has one: the third part of a search. */
  readonly journal?: JournalInputs;
  /** Called with each search's cost, so the run's meter sees it. */
  readonly spent: (usd: number) => void;
}

interface Index {
  /** A note's payload, by id: the first part of its text and its subjects' names (`#notesBatch`). */
  readonly notes: ReadonlyMap<number, Payload>;
  /** A message's payloads by key (seq * `PARTS_PER_MESSAGE` + part). */
  readonly parts: ReadonlyMap<number, Payload>;
  /** An item's or a summary's payload, by row (`rowOf`). */
  readonly journal: ReadonlyMap<string, Payload>;
}

/** The Journal's rows as the index holds them: an item by its number, a summary by its kind and key, each as the words the index embeds for it. */
function journalRows(journal: JournalInputs | undefined): { readonly key: string; readonly text: string; readonly terms: string }[] {
  const rows: { key: string; text: string; terms: string }[] = [];
  for (const item of journal?.items ?? []) {
    const words = itemWords(item);
    const text = partsOf(words)[0];
    if (text !== undefined) {
      rows.push({ key: rowOf({ kind: "item", seq: Number(item.id.slice(1)) }), text, terms: text });
    }
  }
  for (const period of journal?.periods ?? []) {
    const text = partsOf(periodText(period))[0];
    if (text !== undefined) {
      rows.push({ key: rowOf({ kind: "period", period: period.kind, key: period.key }), text, terms: text });
    }
  }
  return rows;
}

/** The payloads of `entries`, whose vectors start at `offset` in `vectors`: an entry whose vector cannot be made is left out. */
function payloadsOf<K>(
  entries: readonly { readonly key: K; readonly terms: string }[],
  vectors: readonly (readonly number[])[],
  offset: number,
): Map<K, Payload> {
  const map = new Map<K, Payload>();
  for (const [at, { key, terms }] of entries.entries()) {
    const vector = quantize(vectors[offset + at] ?? []);
    if (vector !== undefined) {
      map.set(key, { vector, terms: termsOf(terms) });
    }
  }
  return map;
}

/** The index: every message and note made into payloads once, when the first search asks (the desk's pass, run to its end). */
export class FakeMemory implements MemorySearch {
  readonly #inputs: MemoryInputs;
  #index: Promise<Index> | undefined;
  readonly #queries = new Map<string, Int8Array | undefined>();

  constructor(inputs: MemoryInputs) {
    this.#inputs = inputs;
  }

  async #payloads(): Promise<Index> {
    this.#index ??= (async () => {
      const { messages, notes, embed, spent, journal } = this.#inputs;
      const noted = notes.flatMap((note) => {
        const text = partsOf(noteText(note))[0];
        return text === undefined ? [] : [{ key: note.id, text, terms: noteText(note) }];
      });
      const parted = messages.flatMap((message) =>
        partsOf(message.text).map((text, part) => ({ key: message.seq * PARTS_PER_MESSAGE + part, text, terms: text })),
      );
      const rows = journalRows(journal);
      const { vectors, costUsd } = await retried(embed, [
        ...noted.map((each) => each.text),
        ...parted.map((each) => each.text),
        ...rows.map((each) => each.text),
      ]);
      spent(costUsd);
      return {
        notes: payloadsOf(noted, vectors, 0),
        parts: payloadsOf(parted, vectors, noted.length),
        journal: payloadsOf(rows, vectors, noted.length + parted.length),
      };
    })();
    try {
      return await this.#index;
    } catch (error) {
      // A failed embedding is asked for again by the next search, never kept as the answer.
      this.#index = undefined;
      throw error;
    }
  }

  /** The query's vector (`queryVector`); undefined when it cannot be made, and the search then goes by words alone. */
  async #queryVector(query: string): Promise<Int8Array | undefined> {
    if (this.#queries.has(query)) {
      return this.#queries.get(query);
    }
    const text = queryPartOf(query);
    if (text === undefined) {
      return undefined;
    }
    const { vectors, costUsd } = await retried(this.#inputs.embed, [text]);
    this.#inputs.spent(costUsd);
    const vector = quantize(vectors[0] ?? []);
    this.#queries.set(query, vector);
    return vector;
  }

  /** The cosine of `query` to each note's vector, by note id: what recall holds the meaning of a message to (the desk's `noteCosines`). */
  async noteMeaning(query: string): Promise<Map<number, number>> {
    const { notes } = await this.#payloads();
    const vector = await this.#queryVector(query);
    const found = new Map<number, number>();
    if (vector !== undefined) {
      for (const [id, payload] of notes) {
        found.set(id, cosine(vector, payload.vector));
      }
    }
    return found;
  }

  async search(
    input: {
      readonly query: string;
      readonly sources: "all" | "notes" | "chats" | "journal";
      readonly limit: number;
      readonly chatLimit: number;
      readonly journalLimit: number;
      readonly range?: DateRange;
    },
    signal: AbortSignal,
  ): Promise<MemoryMatches> {
    const index = await this.#payloads();
    const vector = await this.#queryVector(input.query);
    const noted =
      input.sources === "chats" || input.sources === "journal" ? { notes: [] as Note[], inRange: 0, holding: 0 } : this.#searchNotes(input, index, vector);
    const chats =
      input.sources === "notes" || input.sources === "journal"
        ? { hits: [] as ChatMatch[], inRange: 0, holding: 0 }
        : this.#searchChats({ ...input, limit: input.chatLimit }, index, vector);
    const journal = await this.#searchJournal(input, signal);
    const crowded = input.range === undefined && (noted.holding > noted.notes.length || chats.holding > chats.hits.length);
    return {
      notes: noted.notes,
      chats: chats.hits,
      ...(journal === undefined ? {} : { journal: journal.matches }),
      wordsOnly: vector === undefined,
      behind: false,
      ...(input.range === undefined
        ? {}
        : { inRange: { notes: noted.inRange, chats: chats.inRange, ...(journal?.inRange === undefined ? {} : { journal: journal.inRange }) } }),
      ...(crowded ? { crowd: { notes: noted.holding, chats: chats.holding } } : {}),
    };
  }

  /** The Journal's part of a search (the desk's `searchJournal` behind `searchJournal` of the reads): none when the run has no Journal or it was not asked for. */
  async #searchJournal(
    input: { readonly query: string; readonly sources: "all" | "notes" | "chats" | "journal"; readonly journalLimit: number; readonly range?: DateRange },
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<typeof searchJournal>> | undefined> {
    const journal = this.#inputs.journal;
    if (journal === undefined || (input.sources !== "all" && input.sources !== "journal")) {
      return undefined;
    }
    const index = await this.#payloads();
    const vector = await this.#queryVector(input.query);
    const rank: JournalRank = async (query, limit, allowed) => {
      const scan = new Scan<string>(vector, query);
      for (const [row, payload] of index.journal) {
        if (allowed === undefined || allowed(refOfRow(row))) {
          scan.add(row, payload);
        }
      }
      return { hits: scan.rank(limit).map((hit) => ({ ref: refOfRow(hit.key), how: howFound(hit) })), wordsOnly: vector === undefined };
    };
    const range = input.range === undefined ? {} : { range: { from: input.range.from, to: input.range.to } };
    return searchJournal(journal.source, rank, journal.policy, { query: input.query, limit: input.journalLimit, ...range }, signal);
  }

  /** The desk's `#searchNotes`. */
  #searchNotes(
    input: { readonly query: string; readonly limit: number; readonly range?: DateRange },
    index: Index,
    vector: Int8Array | undefined,
  ): { readonly notes: Note[]; readonly inRange: number; readonly holding: number } {
    const readable = this.#inputs.notes.filter((note) => input.range === undefined || saidIn(note, input.range));
    const byId = new Map(readable.map((note) => [note.id, note]));
    const scan = new Scan<number>(vector, input.query);
    for (const [id, payload] of index.notes) {
      if (byId.has(id)) {
        scan.add(id, payload, touchedAt(byId.get(id) as Note));
      }
    }
    const found = mergeNoteHits(
      scan.rank(
        input.limit * 2,
        rankedByQuery(readable, input.query, input.limit * 2).map((note) => note.id),
      ),
      (id) => (byId.has(id) ? touchedAt(byId.get(id) as Note) : undefined),
      (a, b) => {
        const [x, y] = [index.notes.get(a)?.vector, index.notes.get(b)?.vector];
        return x === undefined || y === undefined ? undefined : cosine(x, y);
      },
      input.limit,
    ).flatMap((id) => {
      const note = byId.get(id);
      return note === undefined ? [] : [note];
    });
    const holding = scan.holdingAll().length;
    if (input.range === undefined) {
      return { notes: found, inRange: readable.length, holding };
    }
    const listed = new Set(found.map((note) => note.id));
    const rest = readable.filter((note) => !listed.has(note.id)).sort((a, b) => saidDay(b).localeCompare(saidDay(a)) || b.at - a.at || b.id - a.id);
    return { notes: [...found, ...rest].slice(0, input.limit), inRange: readable.length, holding };
  }

  /** The desk's `#searchChats`, `#foundChats` and `#rangeFill`. */
  #searchChats(
    input: { readonly query: string; readonly limit: number; readonly range?: DateRange },
    index: Index,
    vector: Int8Array | undefined,
  ): { readonly hits: ChatMatch[]; readonly inRange: number; readonly holding: number } {
    const messages = this.#inputs.messages;
    const bySeq = new Map(messages.map((message) => [message.seq, message]));
    const said =
      input.range === undefined
        ? undefined
        : messages.filter((message) => message.at >= (input.range as DateRange).fromAt && message.at < (input.range as DateRange).beforeAt);
    const within = said === undefined ? undefined : new Set(said.map((message) => message.seq));
    const scan = new Scan<number>(vector, input.query);
    for (const [key, payload] of index.parts) {
      if (within?.has(Math.floor(key / PARTS_PER_MESSAGE)) !== false) {
        scan.add(key, payload, key);
      }
    }
    const ranked = new Map<number, Ranked<number>>();
    for (const hit of scan.rank(input.limit * 6)) {
      const seq = Math.floor(hit.key / PARTS_PER_MESSAGE);
      if (!ranked.has(seq)) {
        ranked.set(seq, hit);
      }
    }
    const order = withRecency(
      [...ranked].map(([key, hit]) => ({ key, score: hit.score, hit })),
      (seq) => bySeq.get(seq)?.at,
      (a, b) => {
        const [x, y] = [index.parts.get(ranked.get(a)?.key ?? -1)?.vector, index.parts.get(ranked.get(b)?.key ?? -1)?.vector];
        return x === undefined || y === undefined ? undefined : cosine(x, y);
      },
    );
    const hits: ChatMatch[] = [];
    for (const { key: seq, hit } of order) {
      const message = bySeq.get(seq);
      if (message !== undefined) {
        hits.push({ seq, at: message.at, from: message.from, excerpt: excerptOf(message.text, input.query), how: howFound(hit) });
      }
      if (hits.length === input.limit) {
        break;
      }
    }
    const mine = (said ?? []).filter((message) => message.from === "person");
    if (said !== undefined) {
      hits.push(...this.#rangeFill(mine, hits, input));
    }
    return { hits, inRange: mine.length, holding: new Set(scan.holdingAll().map((key) => Math.floor(key / PARTS_PER_MESSAGE))).size };
  }

  /** The desk's `#rangeFill`: the person's own messages of the days that the words did not find, newest first, up to the room the hits left. */
  #rangeFill(mine: readonly Said[], hits: readonly ChatMatch[], input: { readonly query: string; readonly limit: number }): ChatMatch[] {
    const found = new Set(hits.map((hit) => hit.seq));
    return mine
      .filter((message) => !found.has(message.seq))
      .toReversed()
      .slice(0, Math.max(0, input.limit - hits.length))
      .map((message) => ({ seq: message.seq, at: message.at, from: message.from, excerpt: excerptOf(message.text, input.query), how: "range" as const }));
  }
}
