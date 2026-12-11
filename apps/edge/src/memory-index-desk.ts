// Search by meaning (docs/architecture/memory-search.md): your Sylo finds what the person said or noted by what it means as well as by its words,
// in every thread, however old. The desk keeps the index (`memory-index-store.ts`) up to date and answers searches over it.
//
// - Indexing is a background pass, never in the way of a turn and never without keys: each batch of messages (newest first, the first time all the
//   way back) and each note that changed is sent to the embedding model (`model/embed.ts`, zero retention, metered), and the vectors are sealed into
//   rows. A day's calls and spend are capped here, on top of the account's day; past it the pass waits for the next day and a search goes by words.
// - Searching is a scan over the opened rows. Opening a sealed row costs about 0.3 ms, so the opened payloads (vectors and word hashes, never text) of
//   the newest `MAX_HELD_ROWS` rows are held in memory while the keys are, warmed on the alarm, and dropped with the keys (`forget`). A message found
//   is read again from the transcript, so a deleted one is never shown.
// - A search never fails for want of the embedding model: it goes by words alone and says so.
// - Nothing here logs or keeps a message, a note, a query or a vector in the clear: the log holds counts, codes, durations and spend.

import type { DateRange } from "@sylo/cli/context";
import { rankedByQuery } from "@sylo/cli/note-search";
import { touchedAt } from "@sylo/loop/lately";
import {
  cosine,
  INDEX_DIM,
  mergeNoteHits,
  type Payload,
  partsOf,
  quantize,
  queryPartOf,
  type Ranked,
  RECENCY_NEAR,
  Scan,
  termsOf,
  withRecency,
} from "@sylo/loop/memory-index";
import { sensitiveFloor } from "@sylo/loop/sensitive";
import type { KeepingRead } from "@sylo/loop/store";
import { type Committed, MAX_NOTES, type MessageHead, type Note, type NoteStore, type TranscriptStore, theirWords } from "@sylo/loop/store";
import { isProgressMessage } from "@sylo/protocol/client/frames";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { idsField, type Log, logEvent } from "./log.ts";
import { type MemoryIndexStore, type MessageRows, PARTS_PER_MESSAGE } from "./memory-index-store.ts";
import { EMBED_BATCH, type Embedded, type Embedder, EmbedError } from "./model/embed.ts";
import type { PassBudget } from "./pass-budget.ts";
import { Unsaid } from "./removed-notes.ts";
import { RemovedValues, withoutRemoved } from "./removed-values.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { WATCH_MS } from "./sweep-desk.ts";

/** The most messages one batch looks at. */
export const INDEX_BATCH = 32;
/** The most batches one run of the pass makes before it hands the object back and asks to be woken again. */
export const RUN_BATCHES = 3;
/** The index's own ceiling for a day: calls to the embedding model and what they cost. */
export const EMBED_CALLS_A_DAY = 1000;
export const EMBED_USD_A_DAY = 0.05;
/** After a pass is cut short by the model, how long until it tries again, and the most failures in a row before it waits for the next day. */
const RETRY_MS = 60_000;
const FAILS_BEFORE_DAY = 4;
const SOON_MS = 4_000;
const NEXT_RUN_MS = 2_000;
/** How long a search waits for the query's vector before it goes by words alone, and how long a turn's recall does. */
export const QUERY_WAIT_MS = 4_000;
export const RECALL_WAIT_MS = 700;
/** How long the keeper waits for a fact's vector before it goes by words alone: the write is never held for a vector. */
export const KEEP_NEAR_WAIT_MS = 1_500;
/** The most messages a range looks through: the newest of the ones said in it. */
export const MAX_RANGE_MESSAGES = 5000;
/** The most characters of a message shown for a hit. */
export const EXCERPT_CHARS = 280;
/**
 * The most rows of messages searched, the newest: they are held in memory (about 0.6 KB each) because opening a sealed row costs far more than
 * comparing it (docs/architecture/memory-search.md), and an object has 128 MB.
 */
export const MAX_HELD_ROWS = 40_000;
/** The most rows a pass opens to warm that memory before it hands the object back: about a tenth of a second of work. */
export const WARM_ROWS = 400;
/** The most rows one search opens itself, when the alarm has not warmed them yet (about 0.3 ms each): the rest are left, and the answer says it is behind. */
export const SEARCH_OPEN_ROWS = 5_000;

const DUE_KEY = "memory-index.due";
const DAY_KEY = "memory-index.day";
const FAILS_KEY = "memory-index.fails";
/** When the notes were last all looked through for ones whose words changed, and when one was last said to have changed (0 when none since): ids and times only. */
const NOTES_KEY = "memory-index.notes";
/** A pass looks through every note at most this often when none was said to change: a change nothing announced is found by it. */
const NOTES_RESCAN_MS = 60 * 60_000;
/** The numbers of the journal items whose words are to be embedded (numbers alone, never a word), and how many it holds at most. */
const JOURNAL_QUEUE_KEY = "memory-index.journal";
const JOURNAL_QUEUE_MAX = 2000;

export type SearchSources = "all" | "notes" | "chats" | "journal";

/** The most messages the bench's status counts as still to take in: past it, the count says only that many. */
const STATUS_MESSAGES_MAX = 100_000;

/** What the index has still to take in, as the bench's dev route (`/dev/memory-index`) answers it: counts and two flags, no word. */
export interface IndexStatus {
  readonly pendingNotes: number;
  readonly pendingMessages: number;
  /** No pass will run: no model to embed with, or the person has remembering off. */
  readonly off: boolean;
  /** The day's calls or dollars are spent: no pass runs before the next day. */
  readonly dayLimited: boolean;
}

/**
 * Whether a dev user's plaintext Sylo has the index (`plainMemoryIndex`): only locally, and only with `DEV_MEMORY_INDEX` at `1`, which the bench sets on its edges so a
 * local run searches by meaning as an account's Sylo does. Elsewhere, and unset, a dev user's Sylo has none, as before.
 */
export function devMemoryIndexOn(env: { readonly DEV_MEMORY_INDEX?: string }, deployment: string | undefined): boolean {
  return deployment === "local" && env.DEV_MEMORY_INDEX === "1";
}

/**
 * What a piece of work may search of what was asked: the person's own conversation, and a task of theirs that is not in a browser, may read the
 * chats and the journal (the one gate); work an outside event started (a routine's task, a reaction, a card's outcome, an opening) and browser tasks find
 * notes only, as such work could be talked into carrying a conversation out. Undefined when only the chats, or only the journal, were asked for and it
 * may not. The caller also passes false once the work has read outside content (`OutsideMet`); content that reaches a later turn as data is a stated limit
 * in the design doc.
 */
export function sourcesFor(asked: SearchSources, mayReadChats: boolean): SearchSources | undefined {
  if (mayReadChats) {
    return asked;
  }
  return asked === "chats" || asked === "journal" ? undefined : "notes";
}

export interface ChatHit {
  readonly seq: number;
  readonly thread?: string;
  readonly at: number;
  readonly from: "person" | "sylo";
  /** The words of the message, cut to `EXCERPT_CHARS`. Content. */
  readonly excerpt: string;
  /** How it was found: `range` for a message of the person's that only the days asked for brought in. */
  readonly how: "meaning" | "words" | "both" | "range";
}

export interface Found {
  /** Notes, best first. */
  readonly notes: readonly Note[];
  /** Messages, best first. */
  readonly chats: readonly ChatHit[];
  /** True when the query's vector could not be made, so only words were compared. */
  readonly wordsOnly: boolean;
  /** Whether the index still has messages to take in, so an older one may not be found yet. */
  readonly behind: boolean;
  /** Whether a sensitive fact is among what was found, which only work that may read one gets: the caller marks the work as having seen one. */
  readonly sawSensitive: boolean;
  /** With a range: how many notes it holds, and how many messages of the person's were said in it, whether or not they are listed above. */
  readonly inRange?: { readonly notes: number; readonly chats: number };
  /**
   * How many notes and how many messages hold all of the query's words, when that is more than the lists above show and they all may be shown (none left out
   * by topic, sensitive facts readable): the model is told the words are in a crowd, and can add words or give days. Absent for a search of days, or when a
   * count could include what this work may not see.
   */
  readonly crowd?: { readonly notes: number; readonly chats: number };
}

export interface MemoryIndexHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly index: MemoryIndexStore;
  readonly transcript: Pick<TranscriptStore, "bySeqs" | "between">;
  readonly notes: Pick<NoteStore, "list">;
  /** The embedding model, read when a pass or a search starts; undefined where none is configured. */
  readonly embedder: () => Embedder | undefined;
  /** Whether messages and notes can be opened now: always for a plaintext Sylo, for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  readonly turning: () => boolean;
  /** Whether the person's own work is due now and a pass going gives way to it, as a sweep does. */
  readonly yielding?: () => boolean;
  /** Runs `task` in the order frames are handled: every read of the store goes through it, and no model call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** The person's setting for what is kept and left out (read as the sweep reads it). */
  readonly keeping: () => Promise<KeepingRead>;
  /**
   * The values the person took out of Personal Info (`RemovedValues`): a chat hit shows each as taken out, and a note that holds one is not found. Throws
   * what the details' store throws (`SealedStoreLocked` without keys). Absent: none.
   */
  readonly removed?: () => Promise<RemovedValues>;
  /**
   * The messages the notes the person removed were said in, and your Sylo's replies to them (`RemovedNotes`): no chat hit is one of them. Throws what the
   * store throws (`SealedStoreLocked` without keys). Absent: none.
   */
  readonly unsaid?: () => Promise<Unsaid>;
  /** Lab: the messages that said a value a newer note replaced (`RemovedNotes` under its own key), left out of a search that is not about the past. Absent: none. */
  readonly replacedSaid?: () => Promise<Unsaid>;
  readonly wakeAt: (at: number) => void;
  /** The budget of the pass going now: the pass stops between batches once it is over. Absent where none is counted. */
  readonly budget?: () => PassBudget;
  readonly keepAlive: (work: Promise<unknown>) => void;
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
  /**
   * The Journal's items, read for the pass (client protocol, rules 1046 to 1050; design decision 6): the words of one item as they are embedded, and the
   * numbers of the items that are kept. Absent where the Journal has no items, and then none is indexed.
   */
  readonly journal?: {
    /** The words of item number `seq` (its label, ask and result) and when it last changed; undefined for an item that is gone. Needs the keys. */
    readonly get: (seq: number) => Promise<{ readonly text: string; readonly updatedAt: number } | undefined>;
    /** The numbers of every item kept. */
    readonly live: () => Promise<readonly number[]>;
  };
}

/** What a search of the journal's items found: the item numbers, best first, and how each was found. */
export interface JournalFound {
  readonly hits: readonly { readonly seq: number; readonly how: "meaning" | "words" | "both" }[];
  /** True when the query's vector could not be made, so only words were compared. */
  readonly wordsOnly: boolean;
}

interface Day {
  readonly day: string;
  readonly calls: number;
  readonly usd: number;
  readonly queries: number;
}

function dayOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** The words of a note as it is embedded: its text and the names of its subjects. */
export function noteText(note: Pick<Note, "text" | "about">): string {
  return [note.text, ...(note.about ?? []).map((subject) => subject.name)].join(" ");
}

/**
 * A deep import's own use of the index: the embedder its questions and its taking-in are made on, which books them on the import's allowance (`ImportGuard`), so
 * none of it is the index's own day (`EMBED_CALLS_A_DAY`) and none of it moves that day.
 */
export interface ImportUse {
  readonly embedder: Embedder;
}

export class MemoryIndexDesk {
  /** The last message turn recall embedded (`recallCosines`) and its vector, held `RECALL_MEMO_MS` for the told notes' read of the same message. */
  #lastRecall: { readonly message: string; readonly at: number; readonly vector: Int8Array } | undefined;
  /**
   * Whether the notes the index last listed hold a told note (`toldNear` asks nothing when not); undefined until a list says, after a start or a wake, when
   * `toldNear` lists once to know.
   */
  #toldHeld: boolean | undefined;

  readonly #host: MemoryIndexHost;
  readonly #log: Log;
  #running: boolean = false;
  /** The payloads of the messages' rows, by key, with the version of the row each was opened from: held while the keys are. */
  readonly #payloads = new Map<number, { readonly version: number; readonly payload: Payload }>();
  /** The keys of rows that would not open in this session: left alone until the keys change, so one damaged row costs nothing again. */
  readonly #unreadable = new Set<number>();
  /** Whether there are more rows than `MAX_HELD_ROWS`, so the oldest are not searched. */
  #capped: boolean = false;
  /** The vectors of the notes, by note id, with the version of the note each was made from: held while the keys are. */
  #vectors: Map<number, { readonly version: number; readonly payload: Payload }> | undefined;
  /** The vectors of the journal's items, by item number: held while the keys are. */
  #journalVectors: Map<number, Payload> | undefined;
  /** Whether this run of the pass has looked at which items are kept. */
  #reconciled: boolean = false;
  /** Whether this run of the pass has found no note left to embed: the notes are not all opened again by its next batch. */
  #notesClean: boolean = false;

  constructor(host: MemoryIndexHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  get running(): boolean {
    return this.#running;
  }

  /** The keys went, or a history was read back: what was held of the vectors goes. */
  forget(): void {
    this.#vectors = undefined;
    this.#journalVectors = undefined;
    this.#payloads.clear();
    this.#unreadable.clear();
    // Recall's held vector goes with the keys, and whether any told note is kept is asked again.
    this.#lastRecall = undefined;
    this.#toldHeld = undefined;
  }

  holds(): boolean {
    return this.#vectors !== undefined || this.#journalVectors !== undefined || this.#payloads.size > 0;
  }

  /**
   * Brings the messages' payloads held in memory up to the rows: drops those of rows that are gone or changed, opens up to `budget` rows that
   * are not held yet, newest first (opening a sealed row costs, so a search opens each row once for as long as the keys last). True when
   * every row is held, as far as `MAX_HELD_ROWS` allows.
   */
  #refreshPayloads(budget: number): boolean {
    // The newest rows first, one more than are held, to know whether there are older ones that are not.
    const live = this.#host.index.messageKeys(MAX_HELD_ROWS + 1);
    const wanted = [...live.keys()].slice(0, MAX_HELD_ROWS);
    this.#capped = live.size > wanted.length;
    const keep = new Set(wanted);
    for (const [key, held] of this.#payloads) {
      if (!keep.has(key) || live.get(key) !== held.version) {
        this.#payloads.delete(key);
      }
    }
    const missing = wanted.filter((key) => !this.#payloads.has(key) && !this.#unreadable.has(key));
    this.#host.index.openMessages(
      missing.slice(0, budget),
      (key, version, payload) => void this.#payloads.set(key, { version, payload }),
      (key) => void this.#unreadable.add(key),
    );
    return missing.length <= budget;
  }

  /**
   * A message was committed or the notes changed: the pass is due a moment from now. A message alone (`notes: false`) leaves the notes unlooked at: opening
   * every note to find none changed is the pass's biggest read, and a message changes none.
   */
  soon(options: { readonly notes?: boolean } = {}): void {
    if (options.notes !== false) {
      const held = this.#notesLooked();
      this.#host.storage.kv.put(NOTES_KEY, { at: held.at, dirty: this.#host.now() });
    }
    // Without a model to embed with there is nothing to index, and no alarm to set.
    if (this.#host.embedder() !== undefined) {
      this.#due(this.#host.now() + SOON_MS);
    }
  }

  /**
   * Items of the journal were written or changed: their numbers are queued, and the pass is due shortly (decision 6). Only numbers are kept, and the
   * queue is bounded: the oldest fall off, and the pass finds the items it missed by comparing with the kept ones.
   */
  journalChanged(seqs: readonly number[]): void {
    const fresh = seqs.filter((seq) => Number.isSafeInteger(seq) && seq !== 0);
    if (this.#host.journal === undefined || fresh.length === 0) {
      return;
    }
    const queued = this.#journalQueue();
    const next = [...queued.filter((seq) => !fresh.includes(seq)), ...new Set(fresh)].slice(-JOURNAL_QUEUE_MAX);
    this.#host.storage.kv.put(JOURNAL_QUEUE_KEY, next);
    this.soon();
  }

  #journalQueue(): number[] {
    const held: unknown = this.#host.storage.kv.get(JOURNAL_QUEUE_KEY);
    return Array.isArray(held) ? held.filter((seq): seq is number => typeof seq === "number") : [];
  }

  /**
   * What is still to take in, for the bench's wait after an import (`/dev/memory-index`): the notes whose words were not embedded as they stand, and the messages no
   * pass has looked at. Asking makes the pass due, notes included, as an import writes notes and no message that would. Throws `SealedStoreLocked` without keys.
   */
  async status(): Promise<IndexStatus> {
    const keeping = await this.#host.keeping();
    const off = this.#host.embedder() === undefined || keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember);
    // Told notes are indexed like any other, for search and turn recall read them by meaning.
    const notes = await this.#host.serialize(() => this.#host.notes.list({ limit: MAX_NOTES, withTold: true }));
    this.#toldHeld = notes.some((note) => note.told !== undefined);
    const held = this.#host.index.noteVersions();
    const pendingNotes = notes.filter((note) => held.get(note.id) !== note.version && partsOf(noteText(note)).length > 0).length;
    const pendingMessages = this.#host.index.pendingCount(STATUS_MESSAGES_MAX);
    const day = this.#day();
    if (!off && (pendingNotes > 0 || pendingMessages > 0)) {
      this.soon();
    }
    return { pendingNotes, pendingMessages, off, dayLimited: day.calls >= EMBED_CALLS_A_DAY || day.usd >= EMBED_USD_A_DAY };
  }

  /** Keys came, or the object woke: a pass that came due while there were none runs now, and the rows are opened ahead of the first search. */
  wake(): void {
    // Nothing to do, and so no alarm to set, without a model to embed with and without any row to open.
    if (this.#host.embedder() !== undefined || this.#host.index.counts().parts > 0) {
      this.#due(this.#host.now());
    }
  }

  /** The object's alarm: runs the pass if it is due, then opens a few more rows ahead of a search, so the first one finds them held. */
  async alarm(): Promise<void> {
    const due = this.#dueAt();
    if (due !== undefined && due <= this.#host.now()) {
      // This alarm answers the due time; whatever is still to do sets the next.
      this.#host.storage.kv.delete(DUE_KEY);
      await this.run();
      this.#warm();
    }
  }

  #warm(): void {
    if (this.#running || !this.#host.ready() || this.#host.turning()) {
      return;
    }
    try {
      if (!this.#refreshPayloads(WARM_ROWS)) {
        this.#due(this.#host.now() + NEXT_RUN_MS);
      }
    } catch (error) {
      this.#failed(error);
    }
  }

  #dueAt(): number | undefined {
    const held: unknown = this.#host.storage.kv.get(DUE_KEY);
    return typeof held === "number" ? held : undefined;
  }

  #due(at: number): void {
    const was = this.#dueAt();
    const next = was === undefined ? at : Math.min(was, at);
    this.#host.storage.kv.put(DUE_KEY, next);
    this.#host.wakeAt(next);
  }

  #day(): Day {
    const held: unknown = this.#host.storage.kv.get(DAY_KEY);
    const today = dayOf(this.#host.now());
    if (typeof held === "object" && held !== null && (held as Day).day === today) {
      return held as Day;
    }
    return { day: today, calls: 0, usd: 0, queries: 0 };
  }

  #book(change: Partial<Pick<Day, "calls" | "usd" | "queries">>): void {
    const day = this.#day();
    this.#host.storage.kv.put(DAY_KEY, {
      ...day,
      calls: day.calls + (change.calls ?? 0),
      usd: day.usd + (change.usd ?? 0),
      queries: day.queries + (change.queries ?? 0),
    });
  }

  #fails(): number {
    const held: unknown = this.#host.storage.kv.get(FAILS_KEY);
    return typeof held === "number" ? held : 0;
  }

  /** The pass: notes that changed, then messages newest first, until everything is taken in, the day's room is spent or a call fails. */
  async run(): Promise<void> {
    const embedder = this.#host.embedder();
    if (this.#running || embedder === undefined || !this.#host.ready() || this.#host.turning()) {
      return;
    }
    this.#running = true;
    const started = this.#host.now();
    try {
      if (this.#host.index.usingModel(`${embedder.model}:${INDEX_DIM}`)) {
        // Rows made by another model are made again, and what was held of them is not compared with this model's questions.
        this.#vectors = undefined;
        this.#journalVectors = undefined;
        this.#payloads.clear();
        this.#unreadable.clear();
        this.#host.storage.kv.put(NOTES_KEY, { at: this.#notesLooked().at, dirty: started });
      }
      this.#reconciled = false;
      this.#notesClean = false;
      this.#host.storage.kv.delete(DUE_KEY);
      // With remember off nothing new is read into the index, as the sweep files nothing; what is held stays searchable. A setting that can't be read waits.
      const keeping = await this.#host.keeping();
      if (keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember)) {
        this.#log("memoryIndex.pass", { off: true, batches: 0, messages: 0, notes: 0, more: false, ms: this.#host.now() - started });
        return;
      }
      const done = await this.#batches(embedder);
      if (done === undefined) {
        return;
      }
      this.#host.storage.kv.delete(FAILS_KEY);
      if (done.more) {
        this.#due(this.#host.now() + NEXT_RUN_MS);
      }
      this.#log("memoryIndex.pass", { ...done, ms: this.#host.now() - started });
    } catch (error) {
      this.#failed(error);
    } finally {
      this.#running = false;
    }
  }

  /** Batches until all is taken in or `RUN_BATCHES` were made; undefined when the pass had to stop (a turn, no keys, the day's room spent), its next try set. */
  async #batches(embedder: Embedder): Promise<{ readonly batches: number; readonly embedded: number; readonly more: boolean } | undefined> {
    let batches = 0;
    let embedded = 0;
    let more = true;
    const budget = this.#host.budget?.();
    while (more && batches < RUN_BATCHES && roomFor(batches, budget)) {
      if (this.#givingWay() || !this.#host.ready()) {
        this.#due(this.#host.now() + RETRY_MS);
        return undefined;
      }
      const day = this.#day();
      if (day.calls >= EMBED_CALLS_A_DAY || day.usd >= EMBED_USD_A_DAY) {
        this.#log("memoryIndex.dayLimit", { calls: day.calls });
        this.#due(Date.parse(`${day.day}T00:00:00Z`) + 86_400_000 + 60_000);
        return undefined;
      }
      // A notes call that was cut (null) ends the pass; only a pass with no notes to do (undefined) goes on to the messages.
      const notes = await this.#notesBatchIfChanged(embedder);
      // Items are few and small, so they go before the messages; a cut call (null) ends the pass as a notes call does.
      let step = notes;
      if (step === undefined) {
        step = await this.#journalBatch(embedder);
      }
      if (step === undefined) {
        step = await this.#messagesBatch(embedder);
      }
      if (step === null) {
        this.#due(this.#host.now() + RETRY_MS);
        return undefined;
      }
      batches += 1;
      embedded += step?.texts ?? 0;
      more = step !== undefined;
    }
    return { batches, embedded, more };
  }

  /** Whether a turn works or other work of the person's is due: the pass stops between batches and cuts a call going. */
  #givingWay(): boolean {
    return this.#host.turning() || this.#host.yielding?.() === true;
  }

  /** One embed call, cut off the moment a turn starts or work is due (looked for every `WATCH_MS`, as the sweep's call is); null when it was. */
  async #embed(embedder: Embedder, texts: readonly string[], book = true): Promise<Embedded | null> {
    if (this.#givingWay()) {
      return null;
    }
    const controller = new AbortController();
    const watch = setInterval(() => {
      if (this.#givingWay()) {
        controller.abort();
      }
    }, WATCH_MS);
    try {
      return await embedder.embed(texts, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        // The provider may have billed the call; the embedder books its cost, and the day's count of calls keeps it.
        if (book) {
          this.#book({ calls: 1 });
        }
        return null;
      }
      throw error;
    } finally {
      clearInterval(watch);
    }
  }

  /** A pass that failed: no keys is not a failure; a model that fails is tried again later, and after a few times only an hour on. */
  #failed(error: unknown): void {
    if (error instanceof SealedStoreLocked) {
      return;
    }
    const fails = this.#fails() + 1;
    this.#host.storage.kv.put(FAILS_KEY, fails);
    this.#log("memoryIndex.failed", { code: error instanceof EmbedError ? error.code : "error", fails });
    if (!(error instanceof EmbedError)) {
      this.#host.failed(error);
    }
    this.#due(this.#host.now() + (fails >= FAILS_BEFORE_DAY ? 3_600_000 : RETRY_MS * fails));
  }

  #notesLooked(): { readonly at: number; readonly dirty: number } {
    const held = this.#host.storage.kv.get(NOTES_KEY) as { readonly at?: unknown; readonly dirty?: unknown } | undefined;
    return { at: typeof held?.at === "number" ? held.at : 0, dirty: typeof held?.dirty === "number" ? held.dirty : 0 };
  }

  /**
   * A notes batch only when a note was said to change since the notes were last all looked through, or that was an hour ago (or never): the batch opens every
   * note, so a run that has found none left, and a pass after a message alone, do not do it again.
   */
  async #notesBatchIfChanged(embedder: Embedder): Promise<{ readonly texts: number } | null | undefined> {
    const looked = this.#notesLooked();
    if (this.#notesClean || (looked.dirty === 0 && this.#host.now() - looked.at < NOTES_RESCAN_MS)) {
      return undefined;
    }
    const began = this.#host.now();
    const done = await this.#notesBatch(embedder);
    if (done === undefined) {
      this.#notesClean = true;
      // A change said to happen while the notes were looked through stays said.
      const now = this.#notesLooked();
      this.#host.storage.kv.put(NOTES_KEY, { at: began, dirty: now.dirty >= began ? now.dirty : 0 });
    }
    return done;
  }

  /** One batch of notes whose words changed since they were embedded (and the vectors of notes that are gone dropped); undefined when none is left, null when a call was cut off. */
  async #notesBatch(embedder: Embedder, book = true): Promise<{ readonly texts: number } | null | undefined> {
    // Told notes too: a note left out here would have its vector dropped as gone.
    const notes = await this.#host.serialize(() => this.#host.notes.list({ limit: MAX_NOTES, withTold: true }));
    this.#toldHeld = notes.some((note) => note.told !== undefined);
    const live = new Set(notes.map((note) => note.id));
    if (this.#host.index.keepNotes(live) > 0) {
      this.#vectors = undefined;
    }
    const held = this.#host.index.noteVersions();
    const stale = notes.filter((note) => held.get(note.id) !== note.version && partsOf(noteText(note)).length > 0).slice(0, EMBED_BATCH);
    if (stale.length === 0) {
      return undefined;
    }
    const done = await this.#embed(
      embedder,
      stale.map((note) => partsOf(noteText(note))[0] ?? ""),
      book,
    );
    if (done === null) {
      return null;
    }
    if (book) {
      this.#book({ calls: 1, usd: done.costUsd });
    }
    await this.#host.serialize(async () => {
      stale.forEach((note, at) => {
        const vector = quantize(done.vectors[at] ?? []);
        if (vector !== undefined) {
          const payload = { vector, terms: termsOf(noteText(note)) };
          this.#host.index.putNote(note.id, note.version, payload);
          this.#vectors?.set(note.id, { version: note.version, payload });
        }
      });
    });
    return { texts: stale.length };
  }

  /**
   * One batch of journal items whose words changed since they were embedded (and the vectors of items that are gone dropped); undefined when none is
   * left, null when a call was cut off. The first batch of a run compares with the items kept: one the queue missed is queued, one gone loses its row.
   */
  async #journalBatch(embedder: Embedder): Promise<{ readonly texts: number } | null | undefined> {
    const source = this.#host.journal;
    if (source === undefined) {
      return undefined;
    }
    if (!this.#reconciled) {
      const live = new Set(await this.#host.serialize(() => source.live()));
      if (this.#host.index.keepJournal(live) > 0) {
        this.#journalVectors = undefined;
      }
      const have = this.#host.index.journalVectorsHeld();
      const queued = this.#journalQueue().filter((seq) => live.has(seq));
      const missed = [...live].filter((seq) => !have.has(seq) && !queued.includes(seq));
      this.#host.storage.kv.put(JOURNAL_QUEUE_KEY, [...queued, ...missed].slice(-JOURNAL_QUEUE_MAX));
      this.#reconciled = true;
    }
    const held = this.#host.index.journalVersions();
    const queue = this.#journalQueue();
    const made: { readonly seq: number; readonly text: string; readonly updatedAt: number }[] = [];
    const done = new Set<number>();
    for (const seq of queue) {
      if (made.length >= EMBED_BATCH) {
        break;
      }
      const item = await this.#host.serialize(() => source.get(seq));
      const text = item === undefined ? undefined : partsOf(item.text)[0];
      if (item === undefined || text === undefined || held.get(seq) === item.updatedAt) {
        done.add(seq);
      } else {
        made.push({ seq, text, updatedAt: item.updatedAt });
      }
    }
    const settle = (): void => {
      const left = this.#journalQueue().filter((seq) => !done.has(seq));
      if (left.length === 0) {
        this.#host.storage.kv.delete(JOURNAL_QUEUE_KEY);
      } else {
        this.#host.storage.kv.put(JOURNAL_QUEUE_KEY, left);
      }
    };
    if (made.length === 0) {
      settle();
      return undefined;
    }
    const embedded = await this.#embed(
      embedder,
      made.map((each) => each.text),
    );
    if (embedded === null) {
      return null;
    }
    this.#book({ calls: 1, usd: embedded.costUsd });
    await this.#host.serialize(async () => {
      made.forEach((each, at) => {
        done.add(each.seq);
        const vector = quantize(embedded.vectors[at] ?? []);
        if (vector !== undefined) {
          const payload = { vector, terms: termsOf(each.text) };
          this.#host.index.putJournal(each.seq, each.updatedAt, payload);
          this.#journalVectors?.set(each.seq, payload);
        }
      });
    });
    settle();
    return { texts: made.length };
  }

  /**
   * Searches the journal's items for `query`, by meaning and by words, best first (decision 6). By words alone when the query's vector can't be made.
   * `allowed` narrows it to the rows it says yes to (the days a search was given). Throws `SealedStoreLocked` without keys. No gate here: the caller decides
   * who may read the journal. It waits its turn on the object's queue (`serialize`) to
   * read which items are live, so it must not be called from inside a task that holds the queue (a turn's tool): that would wait on itself until the queue's
   * hold ran out. No caller does today; one that does must be given the live items instead.
   */
  async searchJournal(query: string, limit: number, allowed?: (row: number) => boolean): Promise<JournalFound> {
    if (!this.#host.ready()) {
      throw new SealedStoreLocked();
    }
    const vector = await this.queryVector(query, QUERY_WAIT_MS);
    // An item that was erased, or replaced by the day's pass, loses its vector here, before it can be found: the rows follow the items, not the pass.
    const source = this.#host.journal;
    if (source !== undefined) {
      const live = new Set(await this.#host.serialize(() => source.live()));
      if (this.#host.index.keepJournal(live) > 0) {
        this.#journalVectors = undefined;
      }
    }
    if (this.#journalVectors === undefined) {
      const vectors = new Map<number, Payload>();
      this.#host.index.scanJournal((seq, payload) => void vectors.set(seq, payload));
      this.#journalVectors = vectors;
    }
    const kept = this.#host.index.journalVersions();
    const scan = new Scan<number>(vector, query);
    for (const [seq, payload] of this.#journalVectors) {
      if (kept.has(seq) && (allowed === undefined || allowed(seq))) {
        scan.add(seq, payload, seq);
      }
    }
    const how = (hit: { readonly byMeaning: boolean; readonly byWords: boolean }): "meaning" | "words" | "both" => {
      if (hit.byMeaning && hit.byWords) {
        return "both";
      }
      return hit.byMeaning ? "meaning" : "words";
    };
    const hits = scan.rank(limit).map((hit) => ({ seq: hit.key, how: how(hit) }));
    return { hits, wordsOnly: vector === undefined };
  }

  /** One batch of messages, newest first; undefined when every message is taken in, null when a call was cut off. */
  async #messagesBatch(embedder: Embedder): Promise<{ readonly texts: number } | null | undefined> {
    const batch = this.#host.index.pending(INDEX_BATCH);
    if (batch.seqs.length === 0) {
      return undefined;
    }
    const messages = await this.#host.serialize(() => this.#host.transcript.bySeqs(batch.seqs));
    // The vectors come back in the order the texts went, which is the messages' (oldest first), not the batch's (newest first).
    const made = messages.map((message) => ({ seq: message.seq, parts: partsOf(searchable(message) ?? "") }));
    const texts = made.flatMap((each) => each.parts);
    const vectors: Float32Array[] = [];
    for (let at = 0; at < texts.length; at += EMBED_BATCH) {
      const done = await this.#embed(embedder, texts.slice(at, at + EMBED_BATCH));
      if (done === null) {
        return null;
      }
      this.#book({ calls: 1, usd: done.costUsd });
      vectors.push(...done.vectors);
    }
    let next = 0;
    const payloads = new Map<number, Payload[]>();
    for (const each of made) {
      payloads.set(
        each.seq,
        each.parts.flatMap((text) => {
          const vector = quantize(vectors[next++] ?? []);
          return vector === undefined ? [] : [{ vector, terms: termsOf(text) }];
        }),
      );
    }
    // A message the transcript no longer holds, or holds nothing worth finding in, gets only its mark.
    const rows: MessageRows[] = batch.seqs.map((seq) => ({ seq, parts: payloads.get(seq) ?? [] }));
    await this.#host.serialize(async () => this.#host.index.putMessages(batch, rows));
    return { texts: texts.length };
  }

  /** The vectors of the notes, read once while the keys are held. */
  #noteVectors(): Map<number, { readonly version: number; readonly payload: Payload }> {
    const versions = this.#host.index.noteVersions();
    if (this.#vectors === undefined) {
      const vectors = new Map<number, { readonly version: number; readonly payload: Payload }>();
      this.#host.index.scanNotes((id, payload) => void vectors.set(id, { version: versions.get(id) ?? 0, payload }));
      this.#vectors = vectors;
    }
    // A note forgotten has lost its row; what was held of it goes at once, not with the keys.
    for (const id of Array.from(this.#vectors.keys())) {
      if (!versions.has(id)) {
        this.#vectors.delete(id);
      }
    }
    return this.#vectors;
  }

  /**
   * Reads the notes' vectors now, so the first recall after the keys came does not wait on them (they are held while the keys are). Reads nothing
   * without keys and never throws: a recall that finds them unread reads them as it always did.
   */
  warmVectors(): void {
    if (!this.#host.ready()) {
      return;
    }
    try {
      this.#noteVectors();
    } catch {
      // Left for the recall that needs them, which reports what fails.
    }
  }

  /** The query's vector, or undefined when it cannot be made within `wait`: the day's dollars spent, no model, a failure or too slow. */
  async queryVector(query: string, wait: number, own?: ImportUse): Promise<Int8Array | undefined> {
    const embedder = own?.embedder ?? this.#host.embedder();
    const text = queryPartOf(query);
    const day = this.#day();
    // An import's question is held to its own allowance, which its embedder keeps, and not to the index's day.
    if (embedder === undefined || text === undefined || (own === undefined && day.usd >= EMBED_USD_A_DAY * 2)) {
      return undefined;
    }
    try {
      const done = await embedder.embed([text], AbortSignal.timeout(wait));
      if (own === undefined) {
        this.#book({ queries: 1, usd: done.costUsd });
      }
      return quantize(done.vectors[0] ?? []);
    } catch (error) {
      this.#log("memoryIndex.queryFailed", { code: error instanceof EmbedError ? error.code : "error" });
      return undefined;
    }
  }

  /**
   * The cosine of each live note's vector to `vector`, for the notes recall draws on; an empty map while a note has none yet. The vectors are read
   * once and held while the keys are.
   */
  noteCosines(vector: Int8Array, ids: ReadonlySet<number>): Map<number, number> {
    const found = new Map<number, number>();
    for (const [id, held] of this.#noteVectors()) {
      if (ids.has(id)) {
        let sum = 0;
        for (let at = 0; at < INDEX_DIM; at++) {
          sum += (vector[at] ?? 0) * (held.payload.vector[at] ?? 0);
        }
        found.set(id, sum / (127 * 127));
      }
    }
    return found;
  }

  /**
   * The `limit` notes of `among` nearest the note `id` in meaning, best first, never `id` itself and none without a vector: what the nightly merge puts beside a
   * fact it is to look at again, with no floor on the cosine. Empty without keys or when the note has no vector yet; never throws.
   */
  similar(id: number, among: ReadonlySet<number>, limit: number): number[] {
    try {
      return this.#host.ready() ? nearest(this.#noteVectors(), id, among, limit) : [];
    } catch {
      return [];
    }
  }

  /**
   * For a turn's recall: how near the meaning of `message` is to each note of `ids`, or undefined when that can't be had in `RECALL_WAIT_MS`
   * (no model, a slow answer, the day's room spent, no keys, no vectors yet). A turn that gets none recalls by words alone.
   */
  async recallCosines(message: string, ids: ReadonlySet<number>, waitMs = RECALL_WAIT_MS): Promise<Map<number, number> | undefined> {
    // A turn's own message is embedded only when it has something to recall by ("ok", "thanks!" has not); a search's query always is.
    if (!this.#host.ready() || this.#host.embedder() === undefined || partsOf(message).length === 0) {
      return undefined;
    }
    const vector = await this.queryVector(message, waitMs);
    if (vector === undefined) {
      return undefined;
    }
    // Held a moment for the told notes' read of the same message (`toldNear`), which then makes no call of its own.
    this.#lastRecall = { message, at: this.#host.now(), vector };
    const cosines = this.noteCosines(vector, ids);
    return cosines.size === 0 ? undefined : cosines;
  }

  /**
   * The told notes (what your Sylo, or the assistant the person used before, told them) nearest `message` in meaning, best first, at least `TOLD_RECALL_COSINE`
   * apart from none, at most `limit`: what turn recall offers a message. Never a sensitive one, one about a topic
   * left out, or one holding a value taken out of Personal Info. Empty without keys, a readable setting, an embedding within `waitMs` or a vector; never throws.
   */
  async toldNear(message: string, limit: number, waitMs = RECALL_WAIT_MS): Promise<Note[]> {
    try {
      if (!this.#host.ready() || this.#host.embedder() === undefined || partsOf(message).length === 0) {
        return [];
      }
      // An account with no told note (every one outside lab) asks nothing: no embedding, and after a wake one list to know.
      if (this.#toldHeld === undefined) {
        const listed = await this.#host.serialize(() => this.#host.notes.list({ limit: MAX_NOTES, withTold: true }));
        this.#toldHeld = listed.some((note) => note.told !== undefined);
      }
      if (!this.#toldHeld) {
        return [];
      }
      const keeping = await this.#host.keeping();
      if (keeping.state === "unavailable") {
        return [];
      }
      const recalled = this.#lastRecall;
      const vector =
        recalled !== undefined && recalled.message === message && this.#host.now() - recalled.at < RECALL_MEMO_MS
          ? recalled.vector
          : await this.queryVector(message, waitMs);
      if (vector === undefined) {
        return [];
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const all = await this.#host.serialize(() => this.#host.notes.list({ limit: MAX_NOTES, withTold: true }));
      const told = await withoutRemoved(
        all.filter(
          (note) =>
            note.told !== undefined &&
            note.faded !== true &&
            note.sensitive !== true &&
            !leftOutBy(leaveOut, [note.text, note.topic, note.key, note.value, ...(note.about ?? []).map((subject) => subject.name)]),
        ),
        await this.#removed(),
      );
      const held = this.#noteVectors();
      return told
        .flatMap((note) => {
          const mine = held.get(note.id);
          const near = mine?.version === note.version ? cosine(vector, mine.payload.vector) : undefined;
          return near === undefined || near < TOLD_RECALL_COSINE ? [] : [{ note, near }];
        })
        .sort((a, b) => b.near - a.near)
        .slice(0, limit)
        .map(({ note }) => note);
    } catch {
      return [];
    }
  }

  /**
   * The ids of the notes (the facts kept) nearest `text` in words and meaning, best first and never a sensitive one: what the sweep can look at to
   * see what a message touches before it files a new fact. Empty without keys, a readable setting or any note to compare; never throws.
   */
  async relatedFactIds(text: string, limit: number, own?: ImportUse): Promise<number[]> {
    try {
      if (!this.#host.ready()) {
        return [];
      }
      const keeping = await this.#host.keeping();
      if (keeping.state === "unavailable") {
        return [];
      }
      const vector = partsOf(text).length === 0 ? undefined : await this.queryVector(text, RECALL_WAIT_MS, own);
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const removed = await this.#removed();
      return (await this.#searchNotes({ query: text, limit, readsSensitive: false }, vector, leaveOut, removed)).notes.map((note) => note.id);
    } catch {
      return [];
    }
  }

  /**
   * Takes in the notes written or changed since they were embedded, on the import's own embedder and allowance (`ImportUse`), so a fact a deep import replayed on
   * one day is found by meaning on the next. Notes only, in batches while `may` holds; the index's own pass and its day are left alone, and a pass going now
   * is not run over (the facts are then taken in by it). Never throws. Says how many notes it embedded.
   */
  async takeInNotes(own: ImportUse, may: () => boolean): Promise<number> {
    if (this.#running || !this.#host.ready() || this.#host.turning()) {
      return 0;
    }
    this.#running = true;
    let embedded = 0;
    try {
      while (may() && !this.#givingWay()) {
        const done = await this.#notesBatch(own.embedder, false);
        if (done === undefined || done === null) {
          break;
        }
        embedded += done.texts;
      }
    } catch (error) {
      this.#log("memoryIndex.queryFailed", { code: error instanceof EmbedError ? error.code : "error" });
    } finally {
      this.#running = false;
    }
    return embedded;
  }

  /**
   * The live notes this work may read that say much the same as `text` in meaning, those within `RECENCY_NEAR` of its cosine (the band `withRecency` reads two versions
   * of one fact by), newest kept first, at most `limit`. Empty when the words cannot be embedded just now or no note has a vector yet: a caller then has no such note to name.
   * Throws `SealedStoreLocked` without keys. Reads, and books one query to the day, as a search does.
   */
  async nearNotes(text: string, readsSensitive: boolean, limit: number): Promise<Note[]> {
    if (!this.#host.ready()) {
      throw new SealedStoreLocked();
    }
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      throw new SealedStoreLocked();
    }
    const vector = await this.queryVector(text, QUERY_WAIT_MS);
    if (vector === undefined) {
      return [];
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const all = await this.#host.serialize(() => this.#host.notes.list({ limit: MAX_NOTES, leaveOutFaded: true }));
    const readable = await withoutRemoved(
      all.filter(
        (note) =>
          note.faded !== true &&
          (readsSensitive || note.sensitive !== true) &&
          !leftOutBy(leaveOut, [note.text, note.topic, note.key, note.value, ...(note.about ?? []).map((subject) => subject.name)]),
      ),
      await this.#removed(),
    );
    const held = this.#noteVectors();
    const near = readable.filter((note) => {
      const mine = held.get(note.id);
      // Only a vector made for the note as it is now: an edited note's held vector is of its old words.
      return mine?.version === note.version && cosine(vector, mine.payload.vector) >= RECENCY_NEAR;
    });
    return near.sort((a, b) => touchedAt(b) - touchedAt(a)).slice(0, limit);
  }

  /**
   * The `limit` live notes this work may read nearest `text` in meaning, each with its cosine, best first and with no floor: the keeper judges a repeat by them. Only a vector
   * made for the note as it is now counts. Empty when the words cannot be embedded within `KEEP_NEAR_WAIT_MS`, no note has a vector yet or there are no keys; never throws.
   */
  async nearScored(text: string, readsSensitive: boolean, limit: number): Promise<{ readonly id: number; readonly cosine: number }[]> {
    try {
      if (!this.#host.ready()) {
        return [];
      }
      const keeping = await this.#host.keeping();
      if (keeping.state === "unavailable") {
        return [];
      }
      const vector = await this.queryVector(text, KEEP_NEAR_WAIT_MS);
      if (vector === undefined) {
        return [];
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const all = await this.#host.serialize(() => this.#host.notes.list({ limit: MAX_NOTES, leaveOutFaded: true }));
      const readable = await withoutRemoved(
        all.filter(
          (note) =>
            note.faded !== true &&
            (readsSensitive || note.sensitive !== true) &&
            !leftOutBy(leaveOut, [note.text, note.topic, note.key, note.value, ...(note.about ?? []).map((subject) => subject.name)]),
        ),
        await this.#removed(),
      );
      const held = this.#noteVectors();
      const scored: { id: number; cosine: number }[] = [];
      for (const note of readable) {
        const mine = held.get(note.id);
        if (mine?.version === note.version) {
          scored.push({ id: note.id, cosine: cosine(vector, mine.payload.vector) });
        }
      }
      return scored.sort((a, b) => b.cosine - a.cosine).slice(0, limit);
    } catch {
      return [];
    }
  }

  /**
   * Searches the notes and the messages of every thread for `query`: the best `limit` of each, best first. `readsSensitive` is whether this work may
   * read a sensitive fact, which a note marks and the sensitive floor judges for a message. Throws `SealedStoreLocked` without keys.
   */
  async search(input: {
    readonly query: string;
    readonly sources: SearchSources;
    readonly limit: number;
    /** The most messages; `limit` when absent. */
    readonly chatLimit?: number;
    /** Only what was said in these days: every note and message in them is eligible, and the query orders them. */
    readonly range?: DateRange;
    readonly readsSensitive: boolean;
    /** Lab: a note a newer one replaced is history, and stays out unless the person asked about it (`asksHistory`). */
    readonly leaveOutReplaced?: boolean;
    /**
     * Told notes (what your Sylo said) too, at most `TOLD_IN_SEARCH` of them: only `sylo note search`, whose rows say what a told note is. A reader that shows
     * notes as the person's (a temporary chat's recall, a Hub app's notes) leaves it out.
     */
    readonly withTold?: boolean;
  }): Promise<Found> {
    if (!this.#host.ready()) {
      throw new SealedStoreLocked();
    }
    const started = this.#host.now();
    const keeping = await this.#host.keeping();
    // A setting that can't be read may leave a topic out that this would show: nothing is shown, and nothing is sent to be embedded, until it can be.
    if (keeping.state === "unavailable") {
      throw new SealedStoreLocked();
    }
    // The values they took out of Personal Info, read before anything is found: a read that can't say which they are shows nothing.
    const removed = await this.#removed();
    const unsaid = await this.#unsaid(input.leaveOutReplaced === true);
    const vector = await this.queryVector(input.query, QUERY_WAIT_MS);
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const noted =
      input.sources === "chats" || input.sources === "journal"
        ? { notes: [], inRange: 0, holding: 0 }
        : await this.#searchNotes(input, vector, leaveOut, removed);
    const notes = noted.notes;
    const chats =
      input.sources === "notes" || input.sources === "journal"
        ? { hits: [], sensitive: false, complete: true, inRange: 0, holding: 0 }
        : await this.#searchChats({ ...input, limit: input.chatLimit ?? input.limit }, vector, leaveOut, removed, unsaid);
    this.#log("memoryIndex.search", {
      notes: notes.length,
      // The notes it returned, by id alone, in its order: what a bench run scores retrieval by. Numbers only, as the log is content-free.
      ...idsField(notes.map((note) => note.id)),
      chats: chats.hits.length,
      ranged: input.range !== undefined,
      wordsOnly: vector === undefined,
      ms: this.#host.now() - started,
    });
    // Counted from every row that holds the words, so it may only be told when nothing among them is kept from this work.
    const holding = { notes: noted.holding, chats: chats.holding };
    const crowded =
      input.range === undefined && leaveOut.length === 0 && input.readsSensitive && (holding.notes > notes.length || holding.chats > chats.hits.length);
    return {
      notes,
      chats: chats.hits,
      wordsOnly: vector === undefined,
      behind: this.#host.index.behind() || this.#capped || !chats.complete,
      sawSensitive: chats.sensitive || notes.some((note) => note.sensitive === true),
      ...(input.range === undefined ? {} : { inRange: { notes: noted.inRange, chats: chats.inRange } }),
      ...(crowded ? { crowd: holding } : {}),
    };
  }

  /** The messages a search leaves out: those of the notes they removed, and in lab those that said a value a newer note replaced, unless the person asked about the past. */
  async #unsaid(leaveOutReplaced: boolean): Promise<Unsaid> {
    const removed = (await this.#host.unsaid?.()) ?? new Unsaid(new Map());
    return leaveOutReplaced ? removed.plus((await this.#host.replacedSaid?.()) ?? new Unsaid(new Map())) : removed;
  }

  /** The values the person took out of Personal Info, as this search meets them; none where the host keeps none. */
  async #removed(): Promise<RemovedValues> {
    return (await this.#host.removed?.()) ?? new RemovedValues([]);
  }

  async #searchNotes(
    input: {
      readonly query: string;
      readonly limit: number;
      readonly readsSensitive: boolean;
      readonly range?: DateRange;
      readonly leaveOutReplaced?: boolean;
      /** Told notes (what your Sylo said) too: a search's, never the sweep's look at what a message touches. */
      readonly withTold?: boolean;
    },
    vector: Int8Array | undefined,
    leaveOut: readonly string[],
    removed: RemovedValues,
  ): Promise<{ readonly notes: Note[]; readonly inRange: number; readonly holding: number }> {
    // Told notes are found like any other where asked for, at most `TOLD_IN_SEARCH` of them in a list (`toldCapped`), so they never push the person's own facts out.
    const all = await this.#host.serialize(() => this.#host.notes.list({ limit: MAX_NOTES, withTold: input.withTold === true }));
    const readable = await withoutRemoved(
      all.filter(
        (note) =>
          (input.readsSensitive || note.sensitive !== true) &&
          !(input.leaveOutReplaced === true && note.faded === true && note.replacedBy !== undefined) &&
          (input.range === undefined || saidIn(note, input.range)) &&
          !leftOutBy(leaveOut, [note.text, note.topic, note.key, note.value, ...(note.about ?? []).map((subject) => subject.name)]),
      ),
      removed,
    );
    const byId = new Map(readable.map((note) => [note.id, note]));
    const scan = new Scan<number>(vector, input.query);
    for (const [id, held] of this.#noteVectors()) {
      if (byId.get(id)?.version === held.version) {
        scan.add(id, held.payload, touchedAt(byId.get(id) as Note));
      }
    }
    // The scan's notes by meaning and by words, the words side holding as well the matches `sylo note search` has always made (the start of a word, a subject's
    // name) beside the stems the scan compares (`Scan.rank`), and how lately each was said (`mergeNoteHits`): a third list over what the scan found, which puts
    // the newer version of a fact (a note that stands near another in meaning) before the older, and cannot bring in a note nothing matched.
    const held = this.#noteVectors();
    const found = mergeNoteHits(
      scan.rank(
        input.limit * 2,
        rankedByQuery(readable, input.query, input.limit * 2).map((note) => note.id),
      ),
      (id) => (byId.has(id) ? touchedAt(byId.get(id) as Note) : undefined),
      (a, b) => {
        // Only a vector made for the note as it is now: an edited note's held vector is of its old words.
        const current = (id: number) => (held.get(id)?.version === byId.get(id)?.version ? held.get(id)?.payload.vector : undefined);
        const [x, y] = [current(a), current(b)];
        return x === undefined || y === undefined ? undefined : cosine(x, y);
      },
      input.limit * 2,
    ).flatMap((id) => {
      const note = byId.get(id);
      return note === undefined ? [] : [note];
    });
    const holding = scan.holdingAll().length;
    if (input.range === undefined) {
      return { notes: toldCapped(found, input.limit), inRange: readable.length, holding };
    }
    // A range lists what was said in it whether or not the words matched: the best matches first, then the rest of the days newest first.
    const listed = new Set(found.map((note) => note.id));
    const rest = readable.filter((note) => !listed.has(note.id)).sort((a, b) => saidDay(b).localeCompare(saidDay(a)) || b.at - a.at || b.id - a.id);
    return { notes: toldCapped([...found, ...rest], input.limit), inRange: readable.length, holding };
  }

  async #searchChats(
    input: { readonly query: string; readonly limit: number; readonly readsSensitive: boolean; readonly range?: DateRange },
    vector: Int8Array | undefined,
    leaveOut: readonly string[],
    removed: RemovedValues,
    unsaid: Unsaid,
  ): Promise<{ readonly hits: ChatHit[]; readonly sensitive: boolean; readonly complete: boolean; readonly inRange: number; readonly holding: number }> {
    const scan = new Scan<number>(vector, input.query);
    // With a range, the heads (in the clear) of the messages said in it: only their rows are compared, and the person's own fill what the words did not find.
    const said = input.range === undefined ? undefined : await this.#saidIn(input.range);
    // A key is the message's seq and its part, so the best part of a long message stands for it.
    const complete = this.#refreshPayloads(SEARCH_OPEN_ROWS);
    const within = said === undefined ? undefined : new Set(said.map((head) => head.seq));
    for (const [key, held] of this.#payloads) {
      const seq = Math.floor(key / PARTS_PER_MESSAGE);
      // A message a note they removed was said in, or a reply to one, is never compared: no hit, no count, nothing opened.
      if (within?.has(seq) !== false && !unsaid.has(seq)) {
        scan.add(key, held.payload, key);
      }
    }
    const found = await this.#foundChats(scan, input, leaveOut, removed);
    const hits = found.hits;
    let sensitive = found.sensitive;
    const mine = (said ?? []).filter((head) => head.from === "person" && head.run === undefined && head.card === undefined && !unsaid.has(head.seq));
    if (said !== undefined && hits.length < input.limit) {
      const filled = await this.#rangeFill(mine, hits, input, leaveOut, removed);
      hits.push(...filled.hits);
      sensitive ||= filled.sensitive;
    }
    // A message of several parts holds the words once.
    const holding = new Set(scan.holdingAll().map((key) => Math.floor(key / PARTS_PER_MESSAGE))).size;
    return { hits, sensitive, complete, inRange: mine.length, holding };
  }

  /** The scan's best messages, read again from the transcript and kept to those this work may show, best first. */
  async #foundChats(
    scan: Scan<number>,
    input: { readonly query: string; readonly limit: number; readonly readsSensitive: boolean },
    leaveOut: readonly string[],
    removed: RemovedValues,
  ): Promise<{ readonly hits: ChatHit[]; readonly sensitive: boolean }> {
    const ranked = new Map<number, Ranked<number>>();
    for (const hit of scan.rank(input.limit * 6)) {
      const seq = Math.floor(hit.key / PARTS_PER_MESSAGE);
      if (!ranked.has(seq)) {
        ranked.set(seq, hit);
      }
    }
    const messages = await this.#host.serialize(() => this.#host.transcript.bySeqs([...ranked.keys()]));
    const bySeq = new Map<number, Committed>(messages.map((message) => [message.seq, message]));
    const hits: ChatHit[] = [];
    let sensitive = false;
    // The same third list as the notes': among the messages the scan found, the newer go before the older that match alike.
    const order = withRecency(
      [...ranked].map(([key, hit]) => ({ key, score: hit.score, hit })),
      (seq) => bySeq.get(seq)?.at,
      (a, b) => {
        const [x, y] = [this.#payloads.get(ranked.get(a)?.key ?? -1)?.payload.vector, this.#payloads.get(ranked.get(b)?.key ?? -1)?.payload.vector];
        return x === undefined || y === undefined ? undefined : cosine(x, y);
      },
    );
    for (const { key: seq, hit } of order) {
      const message = bySeq.get(seq);
      const words = message === undefined ? undefined : searchable(message);
      if (message === undefined || words === undefined || leftOutBy(leaveOut, [words])) {
        continue;
      }
      const touchy = sensitiveFloor(words);
      if (touchy && !input.readsSensitive) {
        continue;
      }
      sensitive ||= touchy;
      // A value they took out of Personal Info is shown as taken out, before the excerpt is cut, so no part of it is left at an edge.
      hits.push(chatHit(message, await removed.scrub(words), hit, input.query));
      if (hits.length === input.limit) {
        break;
      }
    }
    return { hits, sensitive };
  }

  /** The heads, in the clear, of the newest messages said in the days. */
  async #saidIn(range: DateRange): Promise<readonly MessageHead[]> {
    return await this.#host.serialize(() => this.#host.transcript.between(range.fromAt, range.beforeAt, MAX_RANGE_MESSAGES));
  }

  /** The person's own messages of the days that the words did not find, newest first, up to the room the hits left: a few more are read than wanted, as some are left out. */
  async #rangeFill(
    mine: readonly MessageHead[],
    hits: readonly ChatHit[],
    input: { readonly query: string; readonly limit: number; readonly readsSensitive: boolean },
    leaveOut: readonly string[],
    removed: RemovedValues,
  ): Promise<{ readonly hits: ChatHit[]; readonly sensitive: boolean }> {
    const found = new Set(hits.map((hit) => hit.seq));
    const spare = mine
      .filter((head) => !found.has(head.seq))
      .slice(-(input.limit - hits.length) * 3)
      .reverse();
    const read = await this.#host.serialize(() => this.#host.transcript.bySeqs(spare.map((head) => head.seq)));
    const bySeq = new Map(read.map((message) => [message.seq, message]));
    const added: ChatHit[] = [];
    let sensitive = false;
    for (const head of spare) {
      const message = bySeq.get(head.seq);
      const words = message === undefined ? undefined : searchable(message);
      if (message === undefined || words === undefined || leftOutBy(leaveOut, [words])) {
        continue;
      }
      const touchy = sensitiveFloor(words);
      if (touchy && !input.readsSensitive) {
        continue;
      }
      sensitive ||= touchy;
      added.push({
        seq: message.seq,
        ...(message.thread === undefined ? {} : { thread: message.thread }),
        at: message.at,
        from: message.from,
        excerpt: excerptOf(await removed.scrub(words), input.query),
        how: "range",
      });
      if (hits.length + added.length === input.limit) {
        break;
      }
    }
    return { hits: added, sensitive };
  }
}

/** The local day a note was said, else the UTC day it was kept: what a range reads it by. */
function saidDay(note: Note): string {
  return note.day ?? new Date(note.at).toISOString().slice(0, 10);
}

/** Whether a note was said in the days of the range: by its day when it has one, else by when it was kept. */
function saidIn(note: Note, range: DateRange): boolean {
  if (note.day === undefined) {
    return note.at >= range.fromAt && note.at < range.beforeAt;
  }
  return (range.from === undefined || note.day >= range.from) && (range.to === undefined || note.day <= range.to);
}

/**
 * What of a message the index holds and a search may show as something said in the chat: your Sylo's replies, and the person's own words (`theirWords`), never a tap on a quick
 * reply, whose label your Sylo wrote, a card's answer or a paste. A message with none has nothing to find.
 */
function searchable(message: Committed): string | undefined {
  // A task's progress line is passing news of one task, never something your Sylo said: it is not indexed.
  if (message.from === "sylo") {
    return isProgressMessage(message.messageId) ? undefined : message.text;
  }
  return theirWords(message);
}

function chatHit(message: Committed, words: string, hit: Ranked<number>, query: string): ChatHit {
  return {
    seq: message.seq,
    ...(message.thread === undefined ? {} : { thread: message.thread }),
    at: message.at,
    from: message.from,
    excerpt: excerptOf(words, query),
    how: howFound(hit),
  };
}

function howFound(hit: Ranked<number>): ChatHit["how"] {
  if (hit.byMeaning && hit.byWords) {
    return "both";
  }
  return hit.byMeaning ? "meaning" : "words";
}

/** The `limit` notes of `among` whose vectors are nearest the note `id`'s, best first (ties by id); none where the note has no vector. */
function nearest(vectors: ReadonlyMap<number, { readonly payload: Payload }>, id: number, among: ReadonlySet<number>, limit: number): number[] {
  const mine = vectors.get(id)?.payload.vector;
  if (mine === undefined) {
    return [];
  }
  const found: { id: number; closeness: number }[] = [];
  for (const other of among) {
    const theirs = other === id ? undefined : vectors.get(other)?.payload.vector;
    if (theirs !== undefined) {
      found.push({ id: other, closeness: cosine(mine, theirs) });
    }
  }
  return found
    .sort((x, y) => y.closeness - x.closeness || x.id - y.id)
    .slice(0, limit)
    .map((each) => each.id);
}

/** A message's words flattened and cut to `EXCERPT_CHARS` code points, from a little before the first word of the query it holds when it is long. */
export function excerptOf(text: string, query: string): string {
  const flat = text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  const chars = Array.from(flat);
  if (chars.length <= EXCERPT_CHARS) {
    return flat;
  }
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 4);
  const lower = flat.toLowerCase();
  const found = terms
    .map((term) => lower.indexOf(term))
    .filter((at) => at >= 0)
    .sort((a, b) => a - b)[0];
  const start = found === undefined ? 0 : Math.max(0, Array.from(flat.slice(0, found)).length - 60);
  const cut = chars
    .slice(start, start + EXCERPT_CHARS)
    .join("")
    .trim();
  return `${start > 0 ? "…" : ""}${cut}${start + EXCERPT_CHARS < chars.length ? "…" : ""}`;
}

/** Whether the pass may take another batch: its first is always taken, and the rest while its budget has room. */
function roomFor(batches: number, budget: PassBudget | undefined): boolean {
  return batches === 0 || budget?.over() !== true;
}

/** The most told notes one search lists among the person's own: what your Sylo said never takes their place. */
export const TOLD_IN_SEARCH = 3;

/** The first `limit` of `notes` in their order, with no more than `TOLD_IN_SEARCH` told notes among them (the rest of them passed over). */
export function toldCapped(notes: readonly Note[], limit: number): Note[] {
  const kept: Note[] = [];
  let told = 0;
  for (const note of notes) {
    if (kept.length >= limit) {
      break;
    }
    if (note.told !== undefined) {
      if (told >= TOLD_IN_SEARCH) {
        continue;
      }
      told += 1;
    }
    kept.push(note);
  }
  return kept;
}

/** How near in meaning a told note must stand to a message for turn recall to offer it: above a fact's 0.45, so a message only near the topic is not shown them. */
export const TOLD_RECALL_COSINE = 0.5;

/** How long recall's vector of a message is taken by the told notes' read of the same message (`toldNear`). */
export const RECALL_MEMO_MS = 20_000;
