// Your Sylo's journal, written (client protocol, rules 312 to 325): one entry for each thing it did for the person, put together from what the
// seams of the object tell it and handed to the store, which seals it. No model prose goes into an entry: its params come from a run's own title,
// the subjects and topic of the notes it changed or looked up, the query of a search that found nothing, a routine's title, and the action
// object a person approved.
//
// Every write is queued in the object's one order of changes and never waited for, so a seam that tells the desk of a thing is never held up by
// it, never fails because of it, and may tell it from inside a step of that order. An entry is written once the thing is known to have happened:
// a connector entry only after the outcome of carrying the action out, an approval entry only once the card left `open`.
//
// What is logged of the journal is counts and codes: how many entries a write added or dropped, never a kind, a param, a day or a title.

import type { ApprovedAction } from "@sylo/cli/approval";
import { isJournalThread, type JournalStore, type NewJournalEntry } from "@sylo/loop/journal-store";
import type { SummaryTrigger } from "@sylo/loop/journal-summary";
import type { Note, Run } from "@sylo/loop/store";
import type { JournalFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { clampJournalText, JOURNAL_RETENTION_DAYS, type JournalEntry, type JournalKind, MAX_JOURNAL_ENTRY_TEXT } from "@sylo/protocol/client/journal";
import { isTaskEmoji } from "@sylo/protocol/client/task-emoji";
import type { EdgeRunStore } from "./ended-runs.ts";
import { approvalDraft, type CardEnd, connectionDraft, connectorDraft, runWords, skipReason, transcendedDraft } from "./journal-actions.ts";
import { JournalSummarizer } from "./journal-summarizer.ts";
import { type Log, logEvent } from "./log.ts";
import type { LabelModel } from "./note-labels.ts";
import type { ForgetReason } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { isKnownZone } from "./sticker-wire.ts";
import type { TodoList } from "./todo-list.ts";

/** The params that are words, in the order an entry holds them (rule 314). */
const TEXT_PARAMS = [
  "title",
  "emoji",
  "subject",
  "topic",
  "query",
  "provider",
  "outcome",
  "reason",
  "to",
  "what",
  "who",
  "merchant",
  "amount",
  "when",
  "act",
] as const;
export type TextParam = (typeof TEXT_PARAMS)[number];

/** What a seam gives the desk to write: the kind, what it refers to and its params as the seam has them, before they are made into an entry. */
export interface Draft {
  readonly kind: JournalKind;
  readonly ref?: DraftRef;
  readonly p?: DraftParams;
  /** The side thread the work was in; absent for the main thread. Kept in the clear, so erasing the thread erases the entry. */
  readonly thread?: string | undefined;
  /** When it happened, if not now: a run's own times in the first backfill. */
  readonly at?: number;
}

export interface DraftRef {
  readonly run?: string;
  readonly routine?: string;
  readonly card?: string;
  readonly todo?: string;
  readonly note?: number;
}

export type DraftParams = { readonly [Name in TextParam]?: string | undefined } & { readonly n?: number | undefined };

/** The time zone the person's days are counted in (rule 246), from the book that keeps it; undefined until one is known. */
export type ZoneSource = () => Promise<string | undefined>;

export interface JournalHost {
  readonly journal: JournalStore;
  readonly runs: Pick<EdgeRunStore, "get" | "unfinished" | "ended" | "pruneEnded">;
  /** Where the desk's two marks are kept: when it first ran, and whether the first backfill is done. Times and a flag, nothing else. */
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  readonly now: () => number;
  /** The person's zone as their book keeps it, if it can be read now. */
  readonly zone: ZoneSource;
  /** Whether the `core` key is held, which reading the journal, a run or the zone needs; writing never does. */
  readonly ready: () => boolean;
  /** The object's one order of changes. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** Sends a frame to every connection that had its sync, each as its minor reads it: one below minor 28 gets none of the journal's. */
  readonly broadcast: (frame: ServerFrame) => void;
  /** An entry was written: what the outbox holds goes to the backend. */
  readonly changed: () => void;
  /** Something failed that the person can't see, for the error tracker: never an entry. */
  readonly failed: (error: unknown) => void;
  /** Keeps the object awake for work queued after the frame that caused it. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
  /** What a day's summary needs (rule 318): the configured model, and the names it is written with. None, and no summary is made. */
  readonly summary?: {
    readonly model: () => LabelModel | undefined;
    readonly names: () => { readonly sylo?: string | undefined; readonly person?: string | undefined };
  };
  readonly log?: Log;
}

/** The kind that says how a run ended (rule 316). */
const ENDINGS = { done: "task.finished", failed: "task.failed", stopped: "task.stopped" } as const satisfies Record<"done" | "failed" | "stopped", JournalKind>;

const SINCE_KEY = "journal.since";
const BACKFILLED_KEY = "journal.backfilled";
/** The ended runs the first backfill reads, as many as the sync names (rule 154). */
const BACKFILLED_RUNS = 64;
const REF_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A run the desk saw start, until it ends: the words its end entry needs. */
interface Started {
  readonly title: string;
  readonly emoji: string | undefined;
  readonly thread: string | undefined;
}

export class JournalDesk {
  readonly #host: JournalHost;
  readonly #log: Log;
  readonly #started = new Map<string, Started>();
  readonly #formats = new Map<string, Intl.DateTimeFormat>();
  /** The zone the last device reported, which wins over the book's until a device reports another. */
  #zone: string | undefined;
  /** The `journal` last told every connection, as text: a write that changes nothing of it tells nothing. */
  #told: string | undefined;
  #prunedOn: string | undefined;
  readonly #summaries: JournalSummarizer | undefined;

  constructor(host: JournalHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#summaries =
      host.summary === undefined
        ? undefined
        : new JournalSummarizer({
            ...host,
            ...host.summary,
            dayOf: (at) => this.dayOf(at),
            tell: () => this.tell(),
          });
    if (host.kv.get(SINCE_KEY) === undefined) {
      host.kv.put(SINCE_KEY, host.now());
    }
  }

  /** A device's `hello` reported the zone it is in (rule 246); one `Intl` doesn't know is ignored. */
  zoneReported(zone: string): void {
    if (isKnownZone(zone)) {
      this.#zone = zone;
    }
  }

  /** The zone the person's days are counted in now; undefined until one is known (UTC then). */
  zone(): Promise<string | undefined> {
    return this.#zoneNow();
  }

  /** The person's local day at `at` (rule 313): in the zone a device reported or the book keeps, UTC until one is known. */
  async dayOf(at: number): Promise<string> {
    return localDay(at, await this.#zoneNow(), this.#formats);
  }

  /** The person's local date and time at `at`, `YYYY-MM-DD HH:MM`: how the Journal's items are shown to the model (rule 313's zone). */
  async when(at: number): Promise<string> {
    return localMinute(at, await this.#zoneNow(), this.#formats);
  }

  /** Writes an entry, queued behind whatever the object is doing and never waited for. A draft that can't be made an entry writes nothing. */
  write(draft: Draft): void {
    const at = draft.at ?? this.#host.now();
    this.#queue(() => this.#append(draft, at));
  }

  /** Notes your Sylo kept, changed or took back (rule 316): the subjects and topic they are about, never their words. */
  noted(
    kind: "memory.added" | "memory.edited" | "memory.deleted",
    notes: readonly Pick<Note, "id" | "about" | "topic">[],
    thread?: string,
    reason?: ForgetReason,
  ): void {
    const [first] = notes;
    if (first === undefined) {
      return;
    }
    const many = notes.length > 1;
    this.write({
      kind,
      thread,
      p: { subject: first.about?.[0]?.name, topic: kind === "memory.deleted" ? undefined : first.topic, n: many ? notes.length : undefined, reason },
      ...(many ? {} : { ref: { note: first.id } }),
    });
  }

  /**
   * Facts the one-time re-judge gave back (rule 371): a row for each of `notes`, with its subject and topic, never its words, that opens the fact;
   * and when `more` is more than none a row for that many others, which names none.
   */
  unhid(notes: readonly Pick<Note, "id" | "about" | "topic">[], more: number): void {
    for (const note of notes) {
      this.write({ kind: "memory.edited", p: { subject: note.about?.[0]?.name, topic: note.topic, reason: "unhid" }, ref: { note: note.id } });
    }
    if (more > 0) {
      this.write({ kind: "memory.edited", p: { n: more, reason: "unhid" } });
    }
  }

  /** A request or a question of the person's went out to a contact: who and which, never its words (the commands spec, rule 280). */
  sentToContact(kind: "request" | "ask", name: string | undefined): void {
    this.write({ kind: "connector.shared", p: { what: kind === "ask" ? "a question" : "a request", ...(name === undefined ? {} : { who: name }) } });
  }

  /** A run started (rule 316): its own title and emoji are the things of a model's making an entry holds. */
  runStarted(run: { readonly runId: string; readonly title: string; readonly emoji?: string | undefined; readonly thread?: string | undefined }): void {
    const emoji = run.emoji !== undefined && isTaskEmoji(run.emoji) ? run.emoji : undefined;
    this.#started.set(run.runId, { title: run.title, emoji, thread: run.thread });
    this.write({ kind: "task.started", thread: run.thread, ref: { run: run.runId }, p: { title: run.title, emoji } });
  }

  /** A run ended `done`, `failed` or `stopped`; `reason` is your Sylo's own plain word for why it failed, if it has one. */
  runEnded(runId: string, outcome: "done" | "failed" | "stopped", reason?: string): void {
    const kept = this.#started.get(runId);
    this.#started.delete(runId);
    const kind = ENDINGS[outcome];
    const at = this.#host.now();
    this.#queue(async () => {
      const run = kept ?? (await this.#runOf(runId));
      if (run === undefined) {
        this.#log("journal.unwritten", { count: 1, code: "no_run" });
        return;
      }
      await this.#append({ kind, thread: run.thread, ref: { run: runId }, p: { title: run.title, emoji: run.emoji, reason } }, at);
    });
    this.#summarize("run");
  }

  /** A device was answered a `journal_list` showing `days`: today's summary and the page's finished days are looked at (rule 318). */
  listed(days: readonly string[]): void {
    this.#summarize("list", days);
  }

  // A pass of the day summary, never waited for; it makes a call only while the `core` key is held and the day's budget has room.
  #summarize(trigger: SummaryTrigger, days?: readonly string[]): void {
    if (this.#summaries !== undefined) {
      this.#host.keepAlive?.(this.#summaries.consider(trigger, days));
    }
  }

  /**
   * A card left `open` (rule 315): its entry comes from the action object the person approved, once the state changed, never from a model's
   * words. An action carried out `done` also writes its connector entry (rule 316), which a failed or interrupted one never does.
   */
  cardSettled(card: { readonly cardId: string; readonly thread: string | undefined }, end: CardEnd, action: ApprovedAction): void {
    this.write(approvalDraft(card, end, action));
    if (end.state === "approved" && end.outcome === "done") {
      const at = this.#host.now();
      this.#queue(async () => {
        const draft = connectorDraft(card, action, await this.#zoneNow());
        if (draft !== undefined) {
          await this.#append(draft, at);
        }
      });
    }
  }

  /** An action went out at Transcendence with no card, `done` (rule 316): the connector's entry alone, never an approval's. One that may have gone out is not written as done. */
  carriedOut(
    work: { readonly origin: "turn" | "run"; readonly id: string; readonly thread: string | undefined },
    action: ApprovedAction,
    outcome: "done" | "interrupted" = "done",
  ): void {
    if (outcome !== "done") {
      return;
    }
    const at = this.#host.now();
    this.#queue(async () => {
      const draft = transcendedDraft(work, action, await this.#zoneNow());
      if (draft !== undefined) {
        await this.#append(draft, at);
      }
    });
  }

  /** A connection was made or ended (rule 316): the provider's name and the level granted, never the account. */
  connection(kind: "connector.connected" | "connector.disconnected", provider: string, level?: string): void {
    this.write(connectionDraft(kind, provider, level));
  }

  /** A routine's occurrence ran (rule 316): its title and how it ended. */
  routineFired(routine: string, title: string | undefined, outcome: "done" | "failed" | "stopped"): void {
    this.write({ kind: "routine.fired", ref: { routine }, p: { title, outcome: runWords(outcome) } });
  }

  /** A routine's occurrence didn't run (rule 316), for a reason the person is told of; `title` is absent when it can't be read without keys. */
  routineSkipped(routine: string, title: string | undefined, code: string, detail?: string): void {
    const reason = skipReason(code, detail);
    if (reason !== undefined) {
      this.write({ kind: "routine.skipped", ref: { routine }, p: { title, reason } });
    }
  }

  /** A to-do was made, or ticked off by hand (rule 316). A starter has no words of its own in the object, so its entry holds only the reference. */
  todo(kind: "task.created" | "task.completed", todo: { readonly id: string; readonly title?: string | undefined }): void {
    this.write({ kind, ref: { todo: todo.id }, ...(todo.title === undefined ? {} : { p: { title: todo.title } }) });
  }

  /**
   * What a change of the to-do list did (rule 316): an item the person wrote is a `task.created`, an item ticked by hand or by a button's
   * message is a `task.completed`. A rename of an item writes nothing (rule 614), as the item is neither made nor done. Starters seeded with the list, and items a fact or a parent's children completed, write nothing.
   */
  todosEdited(before: TodoList, after: TodoList): void {
    const was = new Map(before.items.map((item) => [item.id, item]));
    for (const item of after.items) {
      const prior = was.get(item.id);
      if (prior === undefined && item.title !== undefined) {
        this.todo("task.created", { id: item.id, title: item.title });
      } else if (item.state === "done" && prior?.state !== "done" && (item.by === "hand" || item.by === "chat")) {
        this.todo("task.completed", { id: item.id, title: item.title === undefined ? undefined : (item.name ?? item.title) });
      }
    }
  }

  /** `journal` for a sync (rule 317): the counts of today, none of the entries, so it is sent before keys are held. */
  async syncFrame(): Promise<JournalFrame> {
    const today = await this.dayOf(this.#host.now());
    const counts = await this.#host.journal.counts(today);
    return {
      type: "journal",
      today,
      count: counts.count,
      notable: counts.notable,
      ...(counts.newestAt === undefined ? {} : { newestAt: counts.newestAt }),
      ...(counts.summaryAt === undefined ? {} : { summaryAt: counts.summaryAt }),
    };
  }

  /** Tells every connection the counts as they are now, unless they were told them: after a history read back may have brought others. */
  async tell(): Promise<void> {
    const frame = await this.syncFrame();
    const text = JSON.stringify(frame);
    if (text !== this.#told) {
      this.#told = text;
      this.#host.broadcast(frame);
    }
  }

  /** Keys came: the first backfill (rule 316), and the day's pruning. Queued, never waited for. */
  keysCame(): void {
    this.#queue(async () => {
      await this.#backfill();
      await this.#prune();
    });
    this.#summarize("keys");
  }

  /** Drops what is past its retention (rule 323), once a local day. */
  async #prune(): Promise<void> {
    const now = this.#host.now();
    const day = await this.dayOf(now);
    if (this.#prunedOn === day) {
      return;
    }
    this.#prunedOn = day;
    const dropped = await this.#host.journal.prune(now);
    // The runs that ended before the entries that name them are gone keep nothing more: their brief and steps go with the journal's retention.
    await this.#host.runs.pruneEnded(now - JOURNAL_RETENTION_DAYS * 86_400_000);
    if (dropped > 0) {
      this.#log("journal.pruned", { count: dropped });
      this.#host.changed();
    }
  }

  /**
   * The runs that began before the journal existed, written the first time keys can read them (rule 316): at the run's own times, as
   * `task.started` and its ending. A run that began after the desk first ran writes its own, so only older ones are read.
   */
  async #backfill(): Promise<void> {
    const { kv } = this.#host;
    const since = kv.get(SINCE_KEY);
    if (kv.get(BACKFILLED_KEY) === true || typeof since !== "number" || !this.#host.ready()) {
      return;
    }
    const drafts = await this.#earlier(since);
    drafts.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    // Marked before the entries are written: an object evicted halfway through loses the rest of them, and never writes the first ones twice.
    kv.put(BACKFILLED_KEY, true);
    for (const draft of drafts) {
      await this.#append(draft, draft.at ?? 0);
    }
    if (drafts.length > 0) {
      this.#log("journal.backfilled", { count: drafts.length });
    }
  }

  /** The drafts of the runs that began before `since`, unsorted. */
  async #earlier(since: number): Promise<Draft[]> {
    const { runs } = this.#host;
    const drafts: Draft[] = [];
    const seen = new Set<string>();
    for (const ended of await runs.ended(BACKFILLED_RUNS)) {
      seen.add(ended.runId);
      const run = await runs.get(ended.runId);
      if (run !== undefined && run.startedAt < since) {
        drafts.push(startedDraft(run), ...(ended.endedAt < since ? [endedDraft(run, ended.outcome, ended.endedAt)] : []));
      }
    }
    for (const run of await runs.unfinished()) {
      if (!seen.has(run.runId) && run.startedAt < since) {
        drafts.push(startedDraft(run));
      }
    }
    return drafts;
  }

  async #runOf(runId: string): Promise<Started | undefined> {
    try {
      const run = await this.#host.runs.get(runId);
      return run === undefined ? undefined : { title: run.title, emoji: run.emoji, thread: run.thread };
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  #queue(task: () => Promise<void>): void {
    const work = this.#host.serialize(task).catch((error: unknown) => {
      this.#log("journal.unwritten", { count: 1, code: error instanceof SealedStoreLocked ? "no_keys" : "failed" });
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    });
    this.#host.keepAlive?.(work);
  }

  async #append(draft: Draft, at: number): Promise<void> {
    const entry = entryOf(draft, at, await this.dayOf(at));
    const made = await this.#host.journal.append(entry);
    if (made.outcome === "full") {
      this.#log("journal.dropped", { count: 1, code: "full" });
      return;
    }
    this.#log("journal.written", { count: 1, waiting: made.waiting });
    this.#host.broadcast({ type: "journal_entry", entry: made.entry });
    await this.tell();
    this.#host.changed();
    await this.#prune();
  }

  async #zoneNow(): Promise<string | undefined> {
    if (this.#zone !== undefined) {
      return this.#zone;
    }
    try {
      const kept = await this.#host.zone();
      if (kept !== undefined && isKnownZone(kept)) {
        this.#zone = kept;
      }
    } catch (error) {
      // A book that can't be opened now (no keys, or unreadable) leaves the day to UTC; the next write tries again.
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
    return this.#zone;
  }
}

function startedDraft(run: Run): Draft {
  return { kind: "task.started", at: run.startedAt, thread: run.thread, ref: { run: run.runId }, p: { title: run.title, emoji: run.emoji } };
}

function endedDraft(run: Run, outcome: "done" | "failed" | "stopped", at: number): Draft {
  return { kind: ENDINGS[outcome], at, thread: run.thread, ref: { run: run.runId }, p: { title: run.title, emoji: run.emoji } };
}

/**
 * The entry a draft makes (rules 313 to 315): the day it is written in, params made of text as the protocol makes it, at most 480 code points
 * together, a ref of ids that fit, and the thread kept in the clear when it is one.
 */
export function entryOf(draft: Draft, at: number, day: string): NewJournalEntry {
  const p = paramsOf(draft.p);
  const ref = refOf(draft.ref, draft.thread);
  return {
    at,
    day,
    kind: draft.kind,
    ...(ref === undefined ? {} : { ref }),
    ...(p === undefined ? {} : { p }),
    ...(draft.thread !== undefined && isJournalThread(draft.thread) ? { thread: draft.thread } : {}),
  };
}

/** The params a seam's words make (rule 314): each one line of 1 to 120 code points, a count within its range, all within 480 code points. */
export function paramsOf(drafted: DraftParams | undefined): JournalEntry["p"] {
  if (drafted === undefined) {
    return undefined;
  }
  const made: Record<string, string | number> = {};
  let room = MAX_JOURNAL_ENTRY_TEXT;
  for (const name of TEXT_PARAMS) {
    const words = clampJournalText(drafted[name] ?? "");
    if (words === undefined || room <= 0) {
      continue;
    }
    const fitted = [...words].length <= room ? words : clampJournalText([...words].slice(0, room).join(""));
    if (fitted !== undefined) {
      made[name] = fitted;
      room -= [...fitted].length;
    }
  }
  const { n } = drafted;
  if (n !== undefined && Number.isInteger(n) && n >= 0 && n <= 1_000_000) {
    made.n = n;
  }
  return Object.keys(made).length === 0 ? undefined : (made as JournalEntry["p"]);
}

/** What an entry refers to (rule 315): ids of 1 to 64 characters, a note by its number from 1, and the thread. */
export function refOf(drafted: DraftRef | undefined, thread: string | undefined): JournalEntry["ref"] {
  const made: Record<string, string | number> = {};
  for (const name of ["run", "routine", "card", "todo"] as const) {
    const id = drafted?.[name];
    if (id !== undefined && REF_ID.test(id)) {
      made[name] = id;
    }
  }
  if (drafted?.note !== undefined && Number.isSafeInteger(drafted.note) && drafted.note >= 1) {
    made.note = drafted.note;
  }
  if (thread !== undefined && isJournalThread(thread)) {
    made.thread = thread;
  }
  return Object.keys(made).length === 0 ? undefined : (made as JournalEntry["ref"]);
}

/** The calendar day `at` falls on in `zone`, `YYYY-MM-DD`; UTC without a zone `Intl` knows. */
export function localDay(at: number, zone: string | undefined, cache: Map<string, Intl.DateTimeFormat> = new Map()): string {
  const name = zone ?? "UTC";
  let format = cache.get(name);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", { timeZone: name, year: "numeric", month: "2-digit", day: "2-digit" });
    cache.set(name, format);
  }
  const parts = format.formatToParts(new Date(at));
  const part = (type: string): string => parts.find((each) => each.type === type)?.value ?? "";
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

/** The local date and time `at` falls on in `zone`, `YYYY-MM-DD HH:MM`; UTC without a zone `Intl` knows. */
export function localMinute(at: number, zone: string | undefined, cache: Map<string, Intl.DateTimeFormat> = new Map()): string {
  const name = `${zone ?? "UTC"}#minute`;
  let format = cache.get(name);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone ?? "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    cache.set(name, format);
  }
  const parts = format.formatToParts(new Date(at));
  const part = (type: string): string => parts.find((each) => each.type === type)?.value ?? "";
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}
