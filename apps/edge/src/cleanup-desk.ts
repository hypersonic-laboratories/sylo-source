// The weekly tidy of the memory (`@sylo/loop/cleanup` holds the rules: what is looked at, the question, the reading of the answer, the checks). Once a week,
// when the object is idle, the background model looks at a batch of the kept facts at a time, in the order of their main subject so the duplicates of one
// fact are in the same batch, and names the facts that say the same thing twice, the plans whose day has passed, and the facts a newer one replaced.
//
// - Paced: at most `CLEANUP_MAX_CALLS` calls of `CLEANUP_BATCH` facts a pass, and a pass a week. A store bigger than one pass covers is gone through over the
//   weeks: where the last pass stopped (`cursor`) is kept, and the next one goes on from there. It keeps no day of its own: its model is on the account's
//   guard, which alone bounds it, and a call the guard sends nothing for, as the account's day is used up, ends the pass `spent`.
// - Nothing is believed on the model's word: every change is held to `checkCleanup` first, and every replacement, keyed or not, to a second call that reads
//   each pair (`replacementCheck`), made only while the pass has a call left after the batch's own; else that replacement is not written this time
//   and is asked about again only when the model proposes it again, which a batch that keeps falling last in its pass may never get. The check is a
//   call of the pass like any other. The only change is to archive a fact as `faded`, as the daily pass of short facts does (never a removal, and the words are never changed); a fact the person wrote or whose importance they set is never touched; a
//   sensitive fact, and any fact under a topic the person leaves out, is not even sent. A fact that changed since it was read is passed over.
// - Held, not failed, while a turn or a run works, with no keys or no model, or while Remember is off; what is left waits for the next alarm.
// - Forced by the bench's dev route (`/dev/upkeep` with `{"tidy": true}`, a local edge alone): a pass now, whatever the week (still at most
//   `CLEANUP_MAX_CALLS` calls), so weeks of simulated days run in one real day; it waits out a busy object for a while, and answers what it did in counts.
//
// Nothing here keeps or logs a note's words, an id or the model's answer: the log holds counts, durations and spend.

import type { ResponseSchema } from "@sylo/loop/ask-readable";
import {
  CLEANUP_EVERY_DAYS,
  CLEANUP_MAX_CALLS,
  type CleanupChanges,
  type CleanupFact,
  checkCleanup,
  cleanupBatch,
  cleanupRequest,
  readCleanupAnswer,
  replacementCheck,
  settleReplacements,
  toCleanupFact,
} from "@sylo/loop/cleanup";
import { estimatedInputUsd } from "@sylo/loop/extract";
import { type KeepingRead, MAX_NOTES, NoteRefused, type NoteStore } from "@sylo/loop/store";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { estimateTokens } from "@sylo/protocol/tokens";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import { daySpent, type LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** The longest a call is waited for. */
const CALL_MS = 60_000;
/** How long a pass that was held (busy, spent, Remember off, a failed call) waits for its next try. */
export const CLEANUP_RETRY_MS = 30 * 60_000;
/** How many calls in a row may fail on the same batch before it is passed over. */
const MAX_FAILED_TRIES = 3;
const WEEK_MS = CLEANUP_EVERY_DAYS * 24 * 60 * 60_000;

/** Where the tidy is: when the last pass ended, the order of the last fact looked at, and the calls the pass in hand has made. Numbers and an order key. */
const STATE_KEY = "cleanup.state";
/** How many calls in a row failed on the batch it is at. */
const FAILS_KEY = "cleanup.fails";

interface State {
  readonly last: number;
  readonly cursor: string;
  readonly calls: number;
}

interface Counts {
  calls: number;
  costUsd: number;
  looked: number;
  sent: number;
  merged: number;
  past: number;
  replaced: number;
  stale: number;
  refused: number;
  rejected: number;
  unread: number;
}

/** Why a run ended, for the log. */
export type CleanupEnded = "done" | "nomodel" | "locked" | "busy" | "off" | "spent" | "failed" | "unavailable";

/** What a forced pass did, for the bench's dev route: how it ended and its counts, nothing of a note. */
export interface TidyAnswer {
  readonly outcome: CleanupEnded;
  readonly looked: number;
  readonly merged: number;
  readonly past: number;
  readonly replaced: number;
  readonly refused: number;
  readonly rejected: number;
}

/** How long a forced pass waits for a busy object to go idle, and how often it looks. */
const FORCED_WAIT_MS = 60_000;
const FORCED_POLL_MS = 500;

export interface CleanupHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly notes: Pick<NoteStore, "list">;
  /** Runs `task` in the order frames are handled with the notes as the pass writes them: one step, told as the sweep's (the main thread). */
  readonly step: <T>(task: (notes: Pick<NoteStore, "edit">) => Promise<T>) => Promise<T>;
  /** Runs `task` in the order frames are handled: every read of the store here goes through it, and no model call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly keeping: () => Promise<KeepingRead>;
  /** The model a call uses, read when one starts; undefined where none is configured. Background work. */
  readonly model: () => LabelModel | undefined;
  /** Whether the store can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Whether a turn or a run works now: a call waits until none does. */
  readonly busy: () => boolean;
  /** Sets the object's alarm for `at`, unless an earlier one is set. */
  readonly wakeAt: (at: number) => void;
  /** Keeps the object at work until `work` settles. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
  /** Facts were archived: the pages that name them may want their articles written again, the brief and the feed may use the change. */
  readonly wrote?: () => void;
  /** Something failed that the person can't see, for the error tracker: what it throws holds nothing of a note. */
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
  /** When it is for the person, where a local dev clock sets it apart from `now` (`/dev/clock`): what is past or still to come is read from it. `now` when absent. */
  readonly today?: () => number;
}

export class CleanupDesk {
  readonly #host: CleanupHost;
  readonly #log: Log;
  #running: Promise<void> | undefined;

  constructor(host: CleanupHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Whether a run is going now. */
  get running(): boolean {
    return this.#running !== undefined;
  }

  /** When the next pass is due: a week after the last one ended, or now when a pass is half made. */
  #due(): number {
    const state = this.#state();
    return state === undefined || state.calls > 0 ? this.#host.now() : state.last + WEEK_MS;
  }

  /** Sets the alarm for the next pass, once keys are held: at start, once keys come and when Remember is turned on. Nothing when no model is configured. */
  wake(): void {
    if (this.#host.ready() && this.#host.model() !== undefined) {
      this.#host.wakeAt(Math.max(this.#host.now(), this.#due()));
    }
  }

  /** The person's setting changed: a pass held because Remember was off goes on once it is on. */
  keepingChanged(): void {
    this.wake();
  }

  /** The keys went: nothing is held here but numbers. */
  forget(): void {}

  /** The alarm fired: the pass goes on if it is due. Never fails its caller. */
  async alarm(): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    if (!this.#host.ready()) {
      return;
    }
    if (this.#due() > this.#host.now()) {
      this.wake();
      return;
    }
    const running = this.#run(false).then(() => undefined);
    return this.#hold(running);
  }

  /** Holds `run` as the run going, until it settles. */
  #hold<T>(run: Promise<T>): Promise<T> {
    const held = run.finally(() => {
      this.#running = undefined;
    });
    this.#running = held.then(() => undefined);
    return held;
  }

  /**
   * A pass now, for the bench's dev route: whatever the week, after any pass going ends, and once a busy
   * object goes idle (within `waitMs`; `busy` past it). Answers how it ended and its counts. Never fails its caller but as the alarm's pass would.
   */
  async forced(wait: { readonly waitMs?: number; readonly pollMs?: number } = {}): Promise<TidyAnswer> {
    await this.#running;
    const until = Date.now() + (wait.waitMs ?? FORCED_WAIT_MS);
    while (this.#host.busy() && Date.now() < until) {
      await new Promise((done) => setTimeout(done, wait.pollMs ?? FORCED_POLL_MS));
    }
    await this.#running;
    const { ended, counts } = await this.#hold(this.#run(true));
    return {
      outcome: ended,
      looked: counts.looked,
      merged: counts.merged,
      past: counts.past,
      replaced: counts.replaced,
      refused: counts.refused,
      rejected: counts.rejected,
    };
  }

  async #run(force: boolean): Promise<{ readonly ended: CleanupEnded; readonly counts: Counts }> {
    const started = this.#host.now();
    const counts: Counts = { calls: 0, costUsd: 0, looked: 0, sent: 0, merged: 0, past: 0, replaced: 0, stale: 0, refused: 0, rejected: 0, unread: 0 };
    let ended: CleanupEnded;
    try {
      ended = await this.#pass(counts);
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        ended = "locked";
      } else {
        this.#host.failed(error);
        ended = "failed";
      }
    }
    this.#settle(ended);
    this.#log("memory.cleanup", {
      outcome: ended,
      calls: counts.calls,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      looked: counts.looked,
      sent: counts.sent,
      merged: counts.merged,
      retired_past: counts.past,
      retired_replaced: counts.replaced,
      stale: counts.stale,
      refused: counts.refused,
      rejected: counts.rejected,
      unread: counts.unread,
      duration_ms: this.#host.now() - started,
      ...(force ? { forced: true } : {}),
    });
    return { ended, counts };
  }

  /** What is due after a run: the next week's pass when it ended, a later try when it was held, the next keys when it is locked. */
  #settle(ended: CleanupEnded): void {
    switch (ended) {
      case "done":
        this.wake();
        return;
      case "nomodel":
      case "locked":
      case "off":
        return;
      case "busy":
      case "spent":
      case "failed":
      case "unavailable":
        this.#host.wakeAt(this.#host.now() + CLEANUP_RETRY_MS);
        return;
    }
  }

  async #pass(counts: Counts): Promise<CleanupEnded> {
    const model = this.#host.model();
    if (model === undefined) {
      return "nomodel";
    }
    for (;;) {
      if (this.#host.busy()) {
        return "busy";
      }
      const batch = await this.#host.serialize(() => this.#next());
      if (typeof batch === "string") {
        return batch;
      }
      const failed = await this.#go(model, batch, counts);
      if (failed !== undefined) {
        return failed;
      }
      const state = this.#state();
      if (state !== undefined && state.calls === 0) {
        return "done";
      }
    }
  }

  /** The setting and the notes, read together, and the next batch of facts to look at. */
  async #next(): Promise<"off" | "unavailable" | Batch> {
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return "unavailable";
    }
    if (keeping.state === "set" && !keeping.keeping.remember) {
      return "off";
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const notes = await this.#host.notes.list({ limit: MAX_NOTES });
    const { facts, last, end } = cleanupBatch(notes, this.#state()?.cursor ?? "");
    const sendable = facts.filter(
      (note) => !leftOutBy(leaveOut, [note.text, note.topic, note.key, note.value, ...(note.about ?? []).map((subject) => subject.name)]),
    );
    return { facts: sendable.map(toCleanupFact), looked: facts.length, last, end };
  }

  /**
   * One batch asked, answered, checked and written, and the pass moved past it; "failed" when the model gave no answer and the batch is tried again,
   * "spent" when the account's guard sent nothing and the batch waits.
   */
  async #go(model: LabelModel, batch: Batch, counts: Counts): Promise<CleanupEnded | undefined> {
    counts.looked += batch.looked;
    const today = new Date((this.#host.today ?? this.#host.now)()).toISOString().slice(0, 10);
    const request = cleanupRequest(batch.facts, today);
    let changes: CleanupChanges | undefined;
    let checked = false;
    if (request !== undefined) {
      counts.sent += batch.facts.length;
      const answered = await this.#call(model, request, counts);
      if (answered === "spent") {
        return "spent";
      }
      if (answered === undefined) {
        if (!this.#giveUp()) {
          return "failed";
        }
      } else {
        this.#host.storage.kv.delete(FAILS_KEY);
        ({ changes, checked } = await this.#checked(model, answered, batch, today, counts));
      }
    }
    const wrote = changes === undefined ? 0 : await this.#write(changes, counts);
    this.#advance(batch, checked ? 2 : 1);
    if (wrote > 0) {
      this.#host.wrote?.();
    }
    return undefined;
  }

  /** The answer read and held to the checks, every replacement to the check call when one may be made; whether one was. */
  async #checked(
    model: LabelModel,
    answered: string,
    batch: Batch,
    today: string,
    counts: Counts,
  ): Promise<{ readonly changes: CleanupChanges | undefined; readonly checked: boolean }> {
    const read = readCleanupAnswer(answered, batch.facts.length);
    if (read === undefined) {
      counts.unread += 1;
      return { changes: undefined, checked: false };
    }
    const found = checkCleanup(read, batch.facts, today);
    const check = replacementCheck(found.unproven);
    const asked = check !== undefined && this.#mayCheck();
    const verdict = asked ? await this.#call(model, check, counts) : undefined;
    // A check the account's guard sent nothing for was not made: its replacements are not written this time.
    const checked = asked && verdict !== "spent";
    const changes = settleReplacements(found, verdict === "spent" ? undefined : verdict);
    counts.rejected += (Object.values(changes.refused) as number[]).reduce((sum, each) => sum + each, 0);
    return { changes, checked };
  }

  /** Whether a check call may be made now: the pass has a call left after the batch's own, and the object is idle. */
  #mayCheck(): boolean {
    return (this.#state()?.calls ?? 0) + 2 <= CLEANUP_MAX_CALLS && !this.#host.busy();
  }

  /** A batch the model did not answer: tried again on the next run, and passed over after `MAX_FAILED_TRIES`. */
  #giveUp(): boolean {
    const tries = this.#failedTries() + 1;
    if (tries < MAX_FAILED_TRIES) {
      this.#host.storage.kv.put(FAILS_KEY, tries);
      return false;
    }
    this.#host.storage.kv.delete(FAILS_KEY);
    return true;
  }

  /** Each fact the checks let through, archived in one step as your Sylo's change; how many were. A fact changed since it was read is passed over. */
  async #write(changes: CleanupChanges, counts: Counts): Promise<number> {
    const targets: { readonly fact: CleanupFact; readonly kind: "merged" | "past" | "replaced" }[] = [
      ...changes.merged.map(({ drop }) => ({ fact: drop, kind: "merged" as const })),
      ...changes.retired.map(({ fact, why }) => ({ fact, kind: why })),
    ];
    if (targets.length === 0) {
      return 0;
    }
    return this.#host.step(async (notes) => {
      let archived = 0;
      for (const { fact, kind } of targets) {
        try {
          const edit = await notes.edit(fact.id, fact.version, { faded: true }, this.#host.now(), "sylo");
          if (edit.outcome === "done") {
            archived += 1;
            counts[kind] += 1;
          } else {
            counts.stale += 1;
          }
        } catch (error) {
          if (!(error instanceof NoteRefused)) {
            throw error;
          }
          counts.refused += 1;
        }
      }
      return archived;
    });
  }

  /**
   * The call, outside any step, cut off after `CALL_MS`; the account's guard books what it cost. The answer's text, or none; "spent" where the guard sent
   * nothing, as the account's day is used up.
   */
  async #call(
    model: LabelModel,
    request: { readonly system: string; readonly user: string; readonly maxTokens: number; readonly schema?: ResponseSchema },
    counts: Counts,
  ): Promise<string | undefined | "spent"> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALL_MS);
    let text: string | undefined;
    let cost = 0;
    try {
      const answer = await untilAborted(model({ ...request, signal: controller.signal }), controller.signal);
      if (daySpent(answer)) {
        return "spent";
      }
      cost = Number.isFinite(answer.costUsd) && answer.costUsd > 0 ? answer.costUsd : 0;
      text = answer.text;
    } catch (error) {
      if (!controller.signal.aborted) {
        this.#host.failed(error);
      }
      cost = estimatedInputUsd(estimateTokens(request.system) + estimateTokens(request.user));
    } finally {
      clearTimeout(timer);
    }
    counts.calls += 1;
    counts.costUsd += cost;
    return text;
  }

  /** The pass has gone through `batch` with `made` calls: where it stands moves on, and a pass of `CLEANUP_MAX_CALLS` calls, or one that reached the last fact, ends. */
  #advance(batch: Batch, made: number): void {
    const state = this.#state();
    const calls = (state?.calls ?? 0) + made;
    const over = batch.end || calls >= CLEANUP_MAX_CALLS;
    this.#put({ last: over ? this.#host.now() : (state?.last ?? 0), cursor: batch.end ? "" : batch.last, calls: over ? 0 : calls });
  }

  #failedTries(): number {
    const held: unknown = this.#host.storage.kv.get(FAILS_KEY);
    return typeof held === "number" && Number.isSafeInteger(held) && held >= 0 ? held : 0;
  }

  #state(): State | undefined {
    const held: unknown = this.#host.storage.kv.get(STATE_KEY);
    if (typeof held !== "object" || held === null) {
      return undefined;
    }
    const { last, cursor, calls } = held as Record<string, unknown>;
    return typeof last === "number" &&
      Number.isFinite(last) &&
      typeof cursor === "string" &&
      typeof calls === "number" &&
      Number.isSafeInteger(calls) &&
      calls >= 0
      ? { last, cursor, calls }
      : undefined;
  }

  #put(state: State): void {
    this.#host.storage.kv.put(STATE_KEY, state);
  }
}

/** The next stretch of facts: those that may be sent, how many were looked at, and where the stretch ends. */
interface Batch {
  readonly facts: readonly CleanupFact[];
  readonly looked: number;
  readonly last: string;
  readonly end: boolean;
}
