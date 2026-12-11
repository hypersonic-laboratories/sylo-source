// The outcome sweep: your Sylo notes down what it did for the person (a task that finished, an action they approved and that went through), so
// it remembers its own work and can say what it booked, sent or promised (client protocol, rules 693 to 696; the rules of what is read and kept
// are `@sylo/loop/outcomes`). The memory sweep (`sweep-desk.ts`) is the person's words only and stays so; this is the other side of the
// conversation, and its notes are your Sylo's own words, never `said`, so none of them reaches the prompt, the brief or Lately.
//
// - The work waiting is a queue in a sealed record of the store's (`checkpoints`): of a task, the seq of its last message in the transcript, which
//   is read again when the call is made (a message deleted or a thread erased since is simply not there, and its item goes); of an action, the
//   words of its card. An item is made once, by the seam that knows the thing is done: a run that ended `done` and read and wrote nothing
//   sensitive, a card whose action went through. Nothing is queued with `remember` off.
// - Never in the way of a turn: it starts only when no turn works, and a turn starting (`interrupt`) or other work coming due (`yielding`) cuts
//   the call at once and drops its answer; the items stay queued. It never waits for a turn and never asks for a key release: with no keys it
//   reads nothing and the work waits for the session that brings them.
// - When: `OUTCOME_QUIET_MS` after the last item was queued, on the object's alarm. It keeps no day of its own: its model is on the account's guard, which
//   alone bounds it, and a call the guard sends nothing for, as the account's day is used up, holds the queue until the next day.
// - Nothing here keeps or logs the words of a task, an action, a note or the model's answer: the log holds counts, codes, durations and spend.
import { type CheckContext, estimatedInputUsd, type KnownFact } from "@sylo/loop/extract";
import {
  checkOutcomes,
  type OutcomeAnswer,
  type OutcomeDrops,
  type OutcomeFact,
  type OutcomeItem,
  type OutcomeRequest,
  outcomeRequest,
  readOutcomeAnswer,
} from "@sylo/loop/outcomes";
import { occasionOrigin, runOccasionId, type SourceOrigin } from "@sylo/loop/sources";
import {
  type CheckpointStore,
  type Committed,
  type KeepingRead,
  MAX_NOTES,
  type Note,
  NoteRefused,
  type NoteStore,
  NotesFull,
  subjectsInUse,
  subjectsNamed,
  type TranscriptStore,
} from "@sylo/loop/store";
import { isProgressMessage, type ServerFrame } from "@sylo/protocol/client/frames";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { estimateTokens } from "@sylo/protocol/tokens";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import { daySpent, type LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** How long after an item is queued a call comes due: what lands together is read together. */
export const OUTCOME_QUIET_MS = 2 * 60_000;
/** How long a failing batch waits before another try. */
const RETRY_MS = 10 * 60_000;
/** The most items queued; a newer one pushes the oldest out. A batch whose call failed this many times in a row is dropped. */
export const OUTCOME_QUEUE_MAX = 40;
const FAILS_BEFORE_DROP = 3;
/** How often a call going looks for a turn or other work coming due, to cut it off: well inside the 2 seconds rule 470 allows. */
const WATCH_MS = 400;
/** The most calls one start chains while items wait: it paces, as what is left is read a quiet time later. */
const CHAIN_MAX = 3;
const DAY_MS = 24 * 60 * 60_000;

/** The sealed record the queue is kept in. */
const QUEUE_KEY = "outcomes";
/** When a call is due: a time alone. */
const DUE_KEY = "outcomes.due";
/** The batch that failed and how many times in a row: ids and a number. */
const FAILS_KEY = "outcomes.fails";

/**
 * An item as the queue keeps it. A task is kept by the seq of its last message (its words are read from the transcript when the call is made); an
 * action by the words of its card.
 */
export interface QueuedOutcome {
  readonly id: string;
  readonly kind: "task" | "action";
  readonly at: number;
  readonly thread?: string;
  readonly title?: string;
  readonly seq?: number;
  readonly text?: string;
  /** A task: when its run started and the seq of the message of the person's that started it, the conversation its facts cite is found by them (rule 787). */
  readonly started?: number;
  readonly by?: number;
  /**
   * Whether a task may have read outside content: the facts its result gives are marked so (`Note.outside`). False only for a task known to have read none; a
   * task queued before this was recorded has none, and is read as having. An action carries none: the person approved what it did.
   */
  readonly outside?: boolean;
}

/**
 * The run and seq of a message that is a task's own words, which the outcome desk reads as the task's latest message: a message of your Sylo's that a run wrote,
 * except its progress line, which only says the step it is on and is never its result.
 */
export function taskWordsOf(frame: ServerFrame): { readonly runId: string; readonly seq: number } | undefined {
  if (frame.type !== "message" || frame.from !== "sylo" || frame.runId === undefined || isProgressMessage(frame.messageId)) {
    return undefined;
  }
  return { runId: frame.runId, seq: frame.seq };
}

/**
 * The queue's item for a task that ended `done`: its last message (read when the call is made), and what finds the conversation its own facts
 * cite: when its run started and the message of the person's that started it, when one did (rule 787).
 */
export function taskItem(
  runId: string,
  run: { readonly thread?: string | undefined; readonly title: string; readonly startedAt: number },
  posted: number,
  startedBy: number | undefined,
  at: number,
  outside: boolean,
): QueuedOutcome {
  return {
    id: `run:${runId}`,
    outside,
    kind: "task",
    at,
    ...(run.thread === undefined ? {} : { thread: run.thread }),
    title: run.title,
    seq: posted,
    started: run.startedAt,
    ...(startedBy === undefined ? {} : { by: startedBy }),
  };
}

export type OutcomeNotes = Pick<NoteStore, "add">;

export interface OutcomeHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  /** The sealed records the queue is kept in. */
  readonly checkpoints: CheckpointStore;
  readonly transcript: Pick<TranscriptStore, "bySeqs">;
  /** The notes, read in the order frames are handled by the caller (`serialize`). */
  readonly notes: Pick<NoteStore, "list">;
  /** Runs `task` in the order frames are handled with the notes as the sweep writes them in `thread` (main when undefined): one step, told as the sweep's. */
  readonly step: <T>(thread: string | undefined, task: (notes: OutcomeNotes) => Promise<T>) => Promise<T>;
  /** Runs `task` in the order frames are handled: every read of the store here goes through it, and no model call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly keeping: () => Promise<KeepingRead>;
  /** The marker of the store the note ids belong to now (rule 138). */
  readonly marker: () => string;
  /** The model a call uses, read when one starts; undefined where none is configured. Background work. */
  readonly model: () => LabelModel | undefined;
  /** Whether a model is configured, asked without a word in the log. Defaults to whether `model` gives one. */
  readonly available?: () => boolean;
  /** Whether the store can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Whether a turn works now. */
  readonly turning: () => boolean;
  /** Whether other work of the person's is due now and a call going gives way to it. */
  readonly yielding?: () => boolean;
  readonly personName: () => string | undefined;
  /**
   * The other names the person has given, from their Personal Info (a full or legal name): a subject that is one of them is the person themselves, as
   * their own name is. None while they can't be read.
   */
  readonly ownNames?: () => Promise<readonly string[]>;
  /** The person's local day at a time, `YYYY-MM-DD`: an outcome is dated by the day it happened. */
  readonly dayOf?: (at: number) => Promise<string>;
  /** Sets the object's alarm for `at`, unless an earlier one is set. */
  readonly wakeAt: (at: number) => void;
  /** Keeps the object at work until `work` settles. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
  /** A call wrote notes: the pages they name may want their articles written. */
  readonly wrote?: () => void;
  /** Something failed that the person can't see, for the error tracker: what it throws holds nothing of a task or a note. */
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
  /** A call or write has ended: what waited for it (a thread's erasure) may go on. */
  readonly settled?: () => void;
  /** Whether `thread` is being erased: nothing is queued for it. */
  readonly erasing?: (thread: string) => boolean;
}

/** The words an item is read from: an action's own, or the words of a message of your Sylo's in the item's thread (a task's brief is its message; the person's own are never read here). */
function wordsOfItem(item: QueuedOutcome, message: Committed | undefined): string | undefined {
  if (item.kind === "action") {
    return item.text;
  }
  return message?.from === "sylo" && message.thread === item.thread ? message.text : undefined;
}

/** Why a call ended, for the log. */
export type OutcomeEnded = "done" | "idle" | "off" | "nomodel" | "locked" | "busy" | "spent" | "aborted" | "failed" | "moved" | "unavailable";

interface Counts {
  calls: number;
  costUsd: number;
  inTokens: number;
  items: number;
  added: number;
  refused: number;
  full: number;
  none: number;
  malformed: number;
  untyped: number;
  dropped: OutcomeDrops | undefined;
}

interface Prepared {
  readonly marker: string;
  readonly thread: string | undefined;
  readonly queued: readonly QueuedOutcome[];
  readonly request: OutcomeRequest;
}

export class OutcomeDesk {
  readonly #host: OutcomeHost;
  readonly #log: Log;
  #running: Promise<void> | undefined;
  #controller: AbortController | undefined;
  /** The end of the last task that held the queue's lock. */
  #lock: Promise<void> = Promise.resolve();

  constructor(host: OutcomeHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Whether a call is going now. */
  get running(): boolean {
    return this.#running !== undefined;
  }

  #has(): boolean {
    return this.#host.available === undefined ? this.#host.model() !== undefined : this.#host.available();
  }

  /**
   * A thing was done: queue it, and a call comes due once it is quiet. Never fails its caller, never waits on a turn. Nothing is queued with no
   * model configured, or with `remember` off. The item's words are the task's seq or the card's, never read here.
   */
  add(item: QueuedOutcome): void {
    if (!this.#has()) {
      return;
    }
    this.#host.keepAlive?.(this.#queueNow(item));
  }

  async #queueNow(item: QueuedOutcome): Promise<void> {
    try {
      // Read before the queue's lock is taken, so no task holds it while it waits for the order frames are handled in.
      const keeping = await this.#host.serialize(() => this.#host.keeping());
      if (keeping.state === "set" && !keeping.keeping.remember) {
        return;
      }
      await this.#exclusive(async () => {
        const queue = await this.#queue();
        if (queue.some((each) => each.id === item.id) || (item.thread !== undefined && this.#host.erasing?.(item.thread) === true)) {
          return;
        }
        await this.#put([...queue, item].slice(-OUTCOME_QUEUE_MAX));
        this.#host.storage.kv.put(DUE_KEY, this.#host.now() + OUTCOME_QUIET_MS);
        this.wake();
      });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  /** Sets the alarm for a call due, once keys are held: at start and once keys come. The alarm never wakes an object for itself. */
  wake(): void {
    const due = time(this.#host.storage.kv.get(DUE_KEY));
    if (due !== undefined && this.#host.ready() && this.#has()) {
      this.#host.wakeAt(due);
    }
  }

  /** The keys went: a call going is cut off. Nothing but times and numbers is held here. */
  forget(): void {
    this.#controller?.abort();
  }

  /** A turn is starting: a call going is abandoned at once, its answer dropped. A turn never waits for this. */
  interrupt(): void {
    this.#controller?.abort();
  }

  /** A side thread was erased: the items of its tasks and actions go with it. Never fails its caller. */
  async erased(thread: string): Promise<void> {
    try {
      await this.#exclusive(async () => {
        const queue = await this.#queue();
        const rest = queue.filter((item) => item.thread !== thread);
        if (rest.length !== queue.length) {
          await this.#put(rest);
        }
      });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  /** The alarm fired: a call due runs now, and the object is kept at work until it ends. Never fails its caller. */
  async alarm(): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    const due = time(this.#host.storage.kv.get(DUE_KEY));
    if (due === undefined || !this.#host.ready() || !this.#has()) {
      return;
    }
    if (due > this.#host.now()) {
      this.wake();
      return;
    }
    const running = this.#chain().finally(() => {
      this.#running = undefined;
      this.#host.settled?.();
    });
    this.#running = running;
    return running;
  }

  async #chain(): Promise<void> {
    let ended: OutcomeEnded = "idle";
    try {
      for (let each = 0; each < CHAIN_MAX; each++) {
        ended = await this.#once();
        if (ended !== "done" || this.#host.yielding?.() === true || (await this.#queued()) === 0) {
          break;
        }
      }
    } catch (error) {
      this.#log("memory.outcomes", { outcome: "thrown" });
      this.#host.failed(error);
      ended = "failed";
    }
    await this.#settle(ended);
  }

  async #queued(): Promise<number> {
    try {
      return (await this.#queue()).length;
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return 0;
      }
      throw error;
    }
  }

  async #settle(ended: OutcomeEnded): Promise<void> {
    const { kv } = this.#host.storage;
    const now = this.#host.now();
    switch (ended) {
      case "done":
      case "idle":
      case "off":
        if (ended === "done" && (await this.#queued()) > 0) {
          kv.put(DUE_KEY, now + OUTCOME_QUIET_MS);
          this.wake();
          return;
        }
        kv.delete(DUE_KEY);
        return;
      case "aborted":
      case "busy":
      case "moved":
      case "unavailable":
        kv.put(DUE_KEY, now + OUTCOME_QUIET_MS);
        this.wake();
        return;
      case "spent":
        // The account's day is used up: no alarm is armed for it, and the first start of the next day carries on.
        kv.put(DUE_KEY, nextDay(now));
        return;
      case "failed":
        kv.put(DUE_KEY, now + RETRY_MS);
        this.wake();
        return;
      case "locked":
      case "nomodel":
        // Due still: the session that brings keys wakes it.
        return;
    }
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // One call

  async #once(): Promise<OutcomeEnded> {
    const started = this.#host.now();
    const counts: Counts = {
      calls: 0,
      costUsd: 0,
      inTokens: 0,
      items: 0,
      added: 0,
      refused: 0,
      full: 0,
      none: 0,
      malformed: 0,
      untyped: 0,
      dropped: undefined,
    };
    const ended = await this.#call(counts);
    this.#log("memory.outcomes", {
      outcome: ended,
      items: counts.items,
      calls: counts.calls,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      in_tokens_est: counts.inTokens,
      added: counts.added,
      none: counts.none,
      malformed: counts.malformed,
      untyped: counts.untyped,
      refused: counts.refused,
      full: counts.full,
      ...Object.fromEntries(Object.entries(counts.dropped ?? {}).map(([reason, count]) => [`dropped_${reason}`, count])),
      duration_ms: this.#host.now() - started,
    });
    if (ended === "done" && counts.added > 0) {
      this.#host.wrote?.();
    }
    return ended;
  }

  async #call(counts: Counts): Promise<OutcomeEnded> {
    const model = this.#host.model();
    if (model === undefined) {
      return "nomodel";
    }
    if (!this.#host.ready()) {
      return "locked";
    }
    if (this.#host.turning()) {
      return "busy";
    }
    let prepared: Prepared | OutcomeEnded;
    try {
      prepared = await this.#host.serialize(() => this.#exclusive(() => this.#prepare()));
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "locked";
      }
      throw error;
    }
    if (typeof prepared === "string") {
      return prepared;
    }
    counts.items = prepared.request.included.length;
    counts.inTokens = estimateTokens(prepared.request.system) + estimateTokens(prepared.request.user);
    const answered = await this.#ask(model, prepared, counts);
    if (typeof answered === "string") {
      return answered;
    }
    try {
      const days = await this.#daysOf(prepared.request.included);
      const ended = await this.#host.step(prepared.thread, (notes) => this.#exclusive(() => this.#write(notes, prepared, answered, counts, days)));
      if (ended === "done") {
        this.#host.storage.kv.delete(FAILS_KEY);
      }
      return ended;
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "locked";
      }
      throw error;
    }
  }

  async #daysOf(items: readonly OutcomeItem[]): Promise<ReadonlyMap<string, string>> {
    const days = new Map<string, string>();
    for (const item of items) {
      const day = await this.#host.dayOf?.(item.at);
      if (day !== undefined) {
        days.set(item.id, day);
      }
    }
    return days;
  }

  /**
   * In one step: the setting read, the queue opened and the items of the oldest one's thread made into a request. With `remember` off the queue
   * is emptied without a call; an item whose message is gone from the transcript is dropped.
   */
  async #prepare(): Promise<Prepared | OutcomeEnded> {
    const marker = this.#host.marker();
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return "unavailable";
    }
    const queue = await this.#queue();
    if (keeping.state === "set" && !keeping.keeping.remember) {
      if (queue.length > 0) {
        await this.#put([]);
      }
      return "off";
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const first = queue[0];
    if (first === undefined) {
      return "idle";
    }
    const inThread = queue.filter((item) => item.thread === first.thread);
    const { items, gone } = await this.#present(inThread, leaveOut);
    if (gone.size > 0) {
      await this.#put(queue.filter((item) => !gone.has(item.id)));
    }
    if (items.length === 0) {
      return "idle";
    }
    const notes = await this.#host.notes.list({ limit: MAX_NOTES });
    // What the model is told of the person's notes (the names it may use, the outcomes already kept) leaves out a left-out topic too.
    const visible = notes.filter(
      (note) =>
        note.sensitive !== true &&
        note.faded !== true &&
        (leaveOut.length === 0 || !leftOutBy(leaveOut, [note.text, ...(note.about ?? []).map((subject) => subject.name)])),
    );
    const dated = await this.#withDays(items);
    const request = outcomeRequest(dated, {
      subjects: subjectsInUse(subjectsNamed(visible)),
      known: visible
        .filter((note) => note.by === "sylo" && note.said !== true)
        .sort((a, b) => b.at - a.at)
        .map(knownOf),
    });
    return { marker, thread: first.thread, queued: inThread.filter((item) => request.included.some((each) => each.id === item.id)), request };
  }

  /** The items of one thread as the call reads them: a task's words re-read from its message, an item gone or touching a left-out topic set apart. */
  async #present(inThread: readonly QueuedOutcome[], leaveOut: readonly string[]): Promise<{ items: OutcomeItem[]; gone: Set<string> }> {
    const items: OutcomeItem[] = [];
    const gone = new Set<string>();
    const wanted = inThread.flatMap((item) => (item.kind === "task" && item.seq !== undefined ? [item.seq] : []));
    const messages = new Map((wanted.length === 0 ? [] : await this.#host.transcript.bySeqs(wanted)).map((message) => [message.seq, message]));
    for (const item of inThread) {
      const message = messages.get(item.seq ?? 0);
      const words = wordsOfItem(item, message);
      // An item the person's left-out topics touch goes nowhere: not to the model, not into a note.
      if (words === undefined || words.trim() === "" || (leaveOut.length > 0 && leftOutBy(leaveOut, [words, item.title]))) {
        gone.add(item.id);
        continue;
      }
      items.push({ id: item.id, kind: item.kind, at: item.at, ...(item.title === undefined ? {} : { title: item.title }), text: words });
    }
    return { items, gone };
  }

  async #withDays(items: readonly OutcomeItem[]): Promise<OutcomeItem[]> {
    const days = await this.#daysOf(items);
    return items.map((item) => {
      const day = days.get(item.id);
      return day === undefined ? item : { ...item, day };
    });
  }

  /** The call: outside any step, cut off the moment a turn starts or other work is due; the account's guard books what it cost. */
  async #ask(model: LabelModel, prepared: Prepared, counts: Counts): Promise<OutcomeAnswer | OutcomeEnded> {
    const controller = new AbortController();
    this.#controller = controller;
    const watch = setInterval(() => {
      if (this.#host.turning() || this.#host.yielding?.() === true) {
        controller.abort();
      }
    }, WATCH_MS);
    let text: string | undefined;
    let cost = 0;
    let answered = false;
    let refused = false;
    try {
      const answer = await untilAborted(
        model({ system: prepared.request.system, user: prepared.request.user, maxTokens: prepared.request.maxTokens, signal: controller.signal }),
        controller.signal,
      );
      cost = Number.isFinite(answer.costUsd) && answer.costUsd > 0 ? answer.costUsd : 0;
      text = answer.text;
      answered = true;
      refused = daySpent(answer);
    } catch (error) {
      if (!controller.signal.aborted) {
        this.#host.failed(error);
        return this.#failed(prepared);
      }
    } finally {
      clearInterval(watch);
      this.#controller = undefined;
      if (!refused) {
        // For the log, the call counts whether it ended well or not: one cut off or failed is billed for its input whatever it reports.
        cost = answered && !controller.signal.aborted ? cost : Math.max(cost, estimatedInputUsd(counts.inTokens));
        counts.calls += 1;
        counts.costUsd += cost;
      }
    }
    // The account's guard sent nothing, as its day is used up: no call was made, and the queue waits for the next day.
    if (refused) {
      return "spent";
    }
    if (controller.signal.aborted || this.#host.turning()) {
      return "aborted";
    }
    const answer = text === undefined ? undefined : readOutcomeAnswer(text);
    return answer ?? (await this.#failed(prepared));
  }

  /** A call or answer that failed: the queue holds, and the same batch failing again and again is dropped. */
  async #failed(prepared: Prepared): Promise<OutcomeEnded> {
    const key = prepared.queued.map((item) => item.id).join("\u0000");
    const held: unknown = this.#host.storage.kv.get(FAILS_KEY);
    const before = typeof held === "object" && held !== null && (held as { key?: unknown }).key === key ? Number((held as { count?: unknown }).count) : 0;
    const count = (Number.isFinite(before) ? before : 0) + 1;
    if (count >= FAILS_BEFORE_DROP) {
      this.#host.storage.kv.delete(FAILS_KEY);
      await this.#exclusive(async () => {
        const gone = new Set(prepared.queued.map((item) => item.id));
        await this.#put((await this.#queue()).filter((item) => !gone.has(item.id)));
      });
    } else {
      this.#host.storage.kv.put(FAILS_KEY, { key, count });
    }
    return "failed";
  }

  /**
   * The results written and the items taken off the queue, in the one step. Everything is read again here: the store may have changed under the
   * call (another marker, a thread erased, a message deleted, the setting turned off).
   */
  async #write(notes: OutcomeNotes, prepared: Prepared, answer: OutcomeAnswer, counts: Counts, days: ReadonlyMap<string, string>): Promise<OutcomeEnded> {
    if (this.#host.turning()) {
      return "aborted";
    }
    if (this.#host.marker() !== prepared.marker) {
      return "moved";
    }
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return "unavailable";
    }
    if (keeping.state === "set" && !keeping.keeping.remember) {
      await this.#put([]);
      return "off";
    }
    const queue = await this.#queue();
    const still = new Set(queue.map((item) => item.id));
    // An item taken off since (its thread erased) is not written from.
    const included = prepared.request.included.filter((item) => still.has(item.id));
    if (included.length !== prepared.request.included.length) {
      return "moved";
    }
    if (await this.#changedSince(prepared)) {
      return "moved";
    }
    const context: CheckContext = {
      leaveOut: keeping.state === "set" ? keeping.keeping.leaveOut : [],
      ...personOf(this.#host.personName(), await this.#host.ownNames?.()),
    };
    const live = await this.#host.notes.list({ limit: MAX_NOTES });
    const checked = checkOutcomes(answer.ops, included, live.map(knownOf), context);
    counts.dropped = checked.dropped;
    counts.none = checked.none;
    counts.malformed = answer.malformed;
    counts.untyped = checked.untyped;
    await this.#keep(notes, checked.added, new Map(included.map((item) => [item.id, item])), prepared, counts, days);
    const taken = new Set(prepared.request.included.map((item) => item.id));
    await this.#put(queue.filter((item) => !taken.has(item.id)));
    return "done";
  }

  /** Whether a task's message was deleted or changed since the request was made (rule 644): the next call reads what is there. */
  async #changedSince(prepared: Prepared): Promise<boolean> {
    const seqs = prepared.queued.flatMap((item) => (item.kind === "task" && item.seq !== undefined ? [item.seq] : []));
    const now = new Map(
      (seqs.length === 0 ? [] : await this.#host.transcript.bySeqs(seqs)).map((message) => [message.seq, message.from === "sylo" ? message.text : undefined]),
    );
    return prepared.queued.some(
      (item) => item.kind === "task" && now.get(item.seq ?? 0) !== prepared.request.included.find((each) => each.id === item.id)?.text,
    );
  }

  /** Writes each checked outcome as a note, counting what the store refused; a full store ends the batch. */
  async #keep(
    notes: OutcomeNotes,
    added: readonly OutcomeFact[],
    byId: ReadonlyMap<string, OutcomeItem>,
    prepared: Prepared,
    counts: Counts,
    days: ReadonlyMap<string, string>,
  ): Promise<void> {
    for (const fact of added) {
      const item = byId.get(fact.item);
      if (item === undefined) {
        continue;
      }
      try {
        await notes.add(fact.text, this.#host.now(), {
          ...noteOf(fact),
          ...dayOfItem(days, item.id),
          // The words of a task's result are the task's, who may have read outside content: so are the facts they give.
          outside: prepared.queued.some((queued) => queued.id === item.id && queued.kind === "task" && queued.outside !== false),
          sourceOrigin: await this.#originOf(item, prepared.queued, prepared.thread),
        });
        counts.added += 1;
      } catch (error) {
        if (!this.#refusal(error, counts)) {
          throw error;
        }
        if (error instanceof NotesFull) {
          return;
        }
      }
    }
  }

  /** The source of an outcome (`originOf`), dated by the person's message that started its task when that can be read. */
  #originOf(item: OutcomeItem, queued: readonly QueuedOutcome[], thread: string | undefined): Promise<SourceOrigin> {
    return originOf(item, queued, thread, async (seq) => {
      const [found] = await this.#host.transcript.bySeqs([seq]);
      return found?.from === "person" ? found.at : undefined;
    });
  }

  /** Counts what the store refused to keep; false for any other error. */
  #refusal(error: unknown, counts: Counts): boolean {
    if (error instanceof NotesFull) {
      counts.full += 1;
      return true;
    }
    if (error instanceof NoteRefused) {
      counts.refused += 1;
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // The queue and the day

  /** Runs `task` once every task before it that reads and writes the queue has ended. */
  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#lock.then(task, task);
    this.#lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async #queue(): Promise<QueuedOutcome[]> {
    const bytes = await this.#host.checkpoints.get(QUEUE_KEY);
    if (bytes === undefined) {
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      parsed = undefined;
    }
    return readQueue(parsed);
  }

  async #put(queue: readonly QueuedOutcome[]): Promise<void> {
    if (queue.length === 0) {
      await this.#host.checkpoints.delete(QUEUE_KEY);
      return;
    }
    await this.#host.checkpoints.put(QUEUE_KEY, new TextEncoder().encode(JSON.stringify(queue)));
  }
}

/**
 * Where a note rests: the conversation of the task or the action it came from (rule 787), found by the same key as the facts the task kept itself,
 * anchored to the message of the person's that started the task and dated by it (rule 359). Never the task's own last message: that is your Sylo's,
 * and a source of the kind `message` is the person's.
 */
async function originOf(
  item: OutcomeItem,
  queued: readonly QueuedOutcome[],
  thread: string | undefined,
  sentAt: (seq: number) => Promise<number | undefined>,
): Promise<SourceOrigin> {
  const held = queued.find((each) => each.id === item.id);
  const where = thread === undefined ? {} : { thread };
  const title = held?.title === undefined ? {} : { title: held.title };
  if (item.kind === "task" && held !== undefined) {
    const run = item.id.replace(/^run:/, "");
    const by = held.by === undefined ? undefined : { seq: held.by };
    const sent = held.by === undefined ? undefined : await sentAt(held.by).catch(() => undefined);
    const origin = occasionOrigin({ id: runOccasionId(run, held.started), ...where, ...by, ...title });
    return sent === undefined ? origin : { ...origin, sent };
  }
  return occasionOrigin({ id: item.id, ...where, ...title });
}

function readQueue(value: unknown): QueuedOutcome[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((each): QueuedOutcome[] => {
    const read = readQueued(each);
    return read === undefined ? [] : [read];
  });
}

function readQueued(each: unknown): QueuedOutcome | undefined {
  if (typeof each !== "object" || each === null) {
    return undefined;
  }
  const { id, kind, at, thread, title, seq, text, started, by, outside } = each as Record<string, unknown>;
  if (typeof id !== "string" || (kind !== "task" && kind !== "action") || typeof at !== "number" || !Number.isFinite(at)) {
    return undefined;
  }
  return {
    id,
    kind,
    at,
    ...(typeof thread === "string" ? { thread } : {}),
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof seq === "number" && Number.isSafeInteger(seq) ? { seq } : {}),
    ...(typeof text === "string" ? { text } : {}),
    ...(typeof started === "number" && Number.isSafeInteger(started) ? { started } : {}),
    ...(typeof by === "number" && Number.isSafeInteger(by) ? { by } : {}),
    ...(typeof outside === "boolean" ? { outside } : {}),
  };
}

/** What a note of an outcome carries but its day and where it rests: your Sylo's, an event, with the checked fact's marks. */
function noteOf(fact: OutcomeFact) {
  return {
    by: "sylo" as const,
    ...(fact.about.length === 0 ? {} : { about: fact.about }),
    ...(fact.key === undefined || fact.value === undefined ? {} : { key: fact.key, value: fact.value }),
    ...(fact.sensitive ? { sensitive: true as const } : {}),
    importance: fact.importance,
    confidence: fact.confidence,
    claim: "event" as const,
    quote: fact.quote,
  };
}

function dayOfItem(days: ReadonlyMap<string, string>, id: string): { readonly day?: string } {
  const day = days.get(id);
  return day === undefined ? {} : { day };
}

function time(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function dayOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** The start of the day after `now`'s, UTC, which is when the account's day rolls. */
function nextDay(now: number): number {
  return Date.parse(`${dayOf(now)}T00:00:00Z`) + DAY_MS;
}

function personOf(name: string | undefined, also: readonly string[] = []): { readonly personName?: string; readonly personAlso?: readonly string[] } {
  return {
    ...(name === undefined || name.trim() === "" ? {} : { personName: name }),
    ...(also.length === 0 ? {} : { personAlso: also }),
  };
}

function knownOf(note: Note): KnownFact {
  return {
    id: note.id,
    text: note.text,
    ...(note.about === undefined ? {} : { about: note.about }),
    ...(note.key === undefined || note.value === undefined ? {} : { key: note.key, value: note.value }),
    ...(note.sensitive === true ? { sensitive: true } : {}),
  };
}
