// Core memory in this object (`@sylo/loop/core-memory` holds the store's rules, `@sylo/loop/core-memory-review` the review's): the two short lists your Sylo
// keeps in view in every conversation, the block the prompt carries, and the review that proposes what to save after a stretch of the person's turns.
//
// - One sealed record under one key of the store's checkpoints: opened only under a key, never in the outbox, never in a log. Beside it this object's
//   storage holds numbers alone (turns since the last review, the mark the review read to).
// - Read as it was when the conversation got going: while turns come within `CORE_STEADY_MS` of each other the prompt keeps the block it read, so what a
//   turn adds does not make the provider read the whole prompt again (the turn that added it has it in its own history). An entry taken out or rewritten
//   is the exception: the block is made again at once, so words the person had removed are never carried on.
// - A write is held to what the person keeps: nothing while that setting can't be read, no new words while Remember is off or under a topic they leave
//   out. A sensitive fact (their health, money, family) is kept as any other; a secret in itself (a card or id number, an exact address, a credential) never is.
// - The review is paced: one call each `CORE_REVIEW_EVERY_TURNS` turns of the person's. It keeps no day of its own: its model is on the account's guard,
//   which alone bounds it. Held, not failed, while a turn or a run works, with no keys or no model, while Remember is off, or while the account's day is
//   used up.

import type { CoreMemoryRefused, CoreMemoryWritten } from "@sylo/cli/context";
import {
  applyCoreBatch,
  CORE_MEMORY_LIMITS,
  CORE_TARGETS,
  type CoreMemoryRecord,
  type CoreOp,
  type CoreOutcome,
  type CoreRefusal,
  type CoreRests,
  type CoreTarget,
  type CoreWriter,
  coreSize,
  coreUsagePercent,
  type GoneFact,
  newCoreMemory,
  readCoreMemory,
  renderCoreMemory,
  type TakenEntry,
  withCoreChange,
  withoutFacts,
} from "@sylo/loop/core-memory";
import {
  CORE_REVIEW_EVERY_TURNS,
  coreReviewRequest,
  coreReviewTokens,
  coreSeedRequest,
  correctionFits,
  planCoreReview,
  planCoreSeed,
  readCoreReviewAnswer,
  type SeedNote,
  seedAnswered,
  seedNotes,
} from "@sylo/loop/core-memory-review";
import { withoutJoiners } from "@sylo/loop/core-memory-scan";
import { estimatedInputUsd, readsAsInstruction } from "@sylo/loop/extract";
import { KNOW_READ_MESSAGES, reflectWindow } from "@sylo/loop/know-how";
import { carriesSecret } from "@sylo/loop/sensitive";
import type { CheckpointStore, KeepingRead, TranscriptStore } from "@sylo/loop/store";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import { daySpent, type LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** Where the sealed record sits among the store's checkpoints. */
export const CORE_MEMORY_KEY = "core-memory";
/** How long between two turns the conversation still reads the block it read: about how long a provider keeps a prompt it has read. */
export const CORE_STEADY_MS = 5 * 60_000;
/** The longest a block is kept however warm the conversation: what was added in a long sitting shows within this. */
export const CORE_STEADY_MOST_MS = 30 * 60_000;
/** How many calls in a row may give no answer on the same stretch of chat before it is passed over. */
const MAX_FAILED_TRIES = 3;
/** The longest a call is waited for. */
const CALL_MS = 60_000;
/** How long a review that was held (busy, spent, a failed call) waits for its next try. */
export const CORE_RETRY_MS = 10 * 60_000;
/** How long a review waits once the account's guard sent nothing, as its day is used up: it paces the tries, and no call is made in them. */
export const CORE_SPENT_RETRY_MS = 60 * 60_000;
/** How long after the turn that made it due a review starts: the person may still be typing. */
export const CORE_REVIEW_QUIET_MS = 60_000;

/** The person's turns since the last review, and whether one is due. */
const TURNS_KEY = "corememory.turns";
/** The seq the last review read to. */
const MARK_KEY = "corememory.mark";
/** Set once the first fill was made or found nothing to make: it is made once for a person. */
const SEEDED_KEY = "corememory.seeded";
/** First fills that failed, so one that keeps failing is given up. */
const SEED_FAILS_KEY = "corememory.seedfails";
/** The earliest a first fill that was held or failed is tried again. */
const SEED_AT_KEY = "corememory.seedat";
/** Where the chat stood, by seq, when the last turn ended. */
const END_KEY = "corememory.end";
/** The stretches of the chat whose replies a clean turn of the person's wrote: pairs of seqs. */
const CLEAN_KEY = "corememory.clean";
const CLEAN_MOST = 80;
/** How much of one message of the person's the review reads: more than the know-how reflection does, since a fact may sit at the end of a long one. */
export const CORE_REVIEW_PERSON_POINTS = 1200;
/** How long what a note's removal took from core memory can be put back by an undo of that removal: the notes' own ten minutes. */
export const CORE_UNDO_MS = 10 * 60_000;
/** The most of the newest messages the first mark looks back through for the turn that began it (`#firstMark`). */
const FIRST_TURN_LOOK = 24;
/** A first fill that could not be made this many times, for whatever reason, is given up: nothing is tried without end. */
const SEED_TRIES_MOST = 24;
/** Every try of a first fill that was not made. */
const SEED_TRIES_KEY = "corememory.seedtries";
/** How a first fill ended. */
type SeedEnded = "done" | "skipped" | "thin" | "off" | "spent" | "unavailable" | "locked" | "failed";
/** When a review came due, so an alarm that fires early waits out the quiet. */
const DUE_KEY = "corememory.due";
/** How many calls in a row gave no answer on the stretch the review is at. */
const FAILS_KEY = "corememory.fails";
/** Set while Remember was seen off: what was said then is passed over when it comes back on. */
const OFF_KEY = "corememory.off";
/**
 * The messages of the person's that a note they forgot or corrected was kept from, while a review may still read them (after the mark): pairs of the
 * message's seq and the note's number. Numbers alone, never a word; each goes once the mark passes it, and all go when everything is forgotten.
 */
const FORGOT_KEY = "corememory.forgot";
/** The most messages of those kept: more than a review reads in one pass. */
const FORGOT_MOST = 240;

export type CoreRead = { readonly state: "set"; readonly record: CoreMemoryRecord } | { readonly state: "unavailable" };

/** Why a write was refused before the store's rules were asked: fixed words for the model, and a code. */
export type CoreKept = "keeping_unreadable" | "remember_off" | "left_out" | "secret" | "instruction" | "unavailable";

export type CoreWrite =
  | {
      readonly ok: true;
      readonly outcome: Extract<CoreOutcome, { ok: true }>;
      readonly usage: string;
      readonly entries: number;
      /** The topics the person leaves out, as the write read them: an entry under one is not said back. */
      readonly leaveOut: readonly string[];
    }
  | {
      readonly ok: false;
      readonly refusal: CoreRefusal;
      /** For a write the list has no room for: the list as it stands, less what a topic the person leaves out names, so the next write can make room. */
      readonly entries?: readonly string[];
    }
  | { readonly ok: false; readonly held: CoreKept };

/** Why a review ended, for the log. */
export type CoreReviewEnded = "done" | "thin" | "nomodel" | "locked" | "busy" | "off" | "spent" | "failed" | "unavailable" | "passed_over";

export interface CoreMemoryHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly checkpoints: CheckpointStore;
  readonly transcript: Pick<TranscriptStore, "latest" | "latestSeq">;
  /** Runs `task` in the order frames are handled: every read and write of the record goes through it, and no model call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly keeping: () => Promise<KeepingRead>;
  /** The model a review uses, read when one starts; undefined where none is configured. Background work. */
  readonly model: () => LabelModel | undefined;
  /** Whether the store can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Whether this account has core memory now. Off, the desk keeps and reads nothing: no mark, no count, no review. */
  readonly on: () => boolean;
  /** Whether a turn or a run works now: a review waits until none does. */
  readonly busy: () => boolean;
  /** Whether a review may also take out or rewrite entries to make room (a bounded tidy), or only add. */
  readonly tidy: () => boolean;
  /**
   * The notes a first fill may rest on: the person's own, not sensitive, under no topic they leave out (what the brief may rest on). Undefined where they
   * can't be read now; absent where the host offers no first fill.
   */
  readonly notes?: () => Promise<readonly SeedNote[] | undefined>;
  /** Sets the object's alarm for `at`, unless an earlier one is set. */
  readonly wakeAt: (at: number) => void;
  /** Something failed that the person can't see, for the error tracker: what it throws holds nothing of the record or the chat. */
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
}

interface Counts {
  calls: number;
  costUsd: number;
  read: number;
  shown: number;
  added: number;
  patched: number;
  removed: number;
  refused: number;
  unfit: number;
}

export class CoreMemoryDesk {
  readonly #host: CoreMemoryHost;
  readonly #log: Log;
  #running: Promise<void> | undefined;
  /** The record once read, in memory only, while keys are held (`forget`). */
  #held: CoreMemoryRecord | undefined;
  /** The block a warm conversation keeps reading, and when it last read it. */
  #steady: { readonly text: string; at: number; readonly made: number } | undefined;
  /** Counts each time everything was forgotten: a review whose call was out across one writes nothing. */
  #epoch = 0;
  /** What a note's removal took, for the minutes an undo of it may come; in memory alone. */
  #taken: (TakenEntry & { readonly at: number; readonly ids: readonly number[] })[] = [];
  /** The facts that went from the notes while a review's or a first fill's call was out. */
  #goneOut: GoneFact[] = [];
  /** Failed attempts to make room, by the work that made them. */

  constructor(host: CoreMemoryHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  get running(): boolean {
    return this.#running !== undefined;
  }

  /** Whether anything made from the person's data is held now: content-free, for checks that it goes with the keys. */
  holds(): boolean {
    return this.#held !== undefined || this.#steady !== undefined;
  }

  /** The keys went, or a history was read back: everything read is dropped. */
  forget(): void {
    this.#held = undefined;
    this.#steady = undefined;
  }

  /** The record as it stands. `unavailable` for one that will not read: never taken for an empty one. Throws `SealedStoreLocked` with no key. */
  async read(): Promise<CoreRead> {
    if (this.#held !== undefined) {
      return { state: "set", record: this.#held };
    }
    const bytes = await this.#host.checkpoints.get(CORE_MEMORY_KEY);
    if (bytes === undefined) {
      this.#held = newCoreMemory();
      return { state: "set", record: this.#held };
    }
    let record: CoreMemoryRecord | undefined;
    try {
      record = readCoreMemory(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      record = undefined;
    }
    if (record === undefined) {
      this.#log("core_memory.unread", {});
      return { state: "unavailable" };
    }
    this.#held = record;
    return { state: "set", record };
  }

  /**
   * The block the prompt carries for work that starts now, or undefined for none. Never throws: without keys, with Remember off or its setting unreadable, or
   * with a record that will not read, there is no block, and a failure other than the keys' is reported. An entry under a topic the person leaves out is left out.
   */
  async block(): Promise<string | undefined> {
    try {
      const keeping = await this.#host.keeping();
      if (keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember)) {
        this.#steady = undefined;
        return undefined;
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const read = await this.read();
      if (read.state !== "set") {
        return undefined;
      }
      const now = this.#host.now();
      const held = this.#steady;
      // Kept while turns keep coming, and never past `CORE_STEADY_MOST_MS` from when it was made: what a long sitting added shows before it ends.
      if (held !== undefined && now - held.at <= CORE_STEADY_MS && now - held.made <= CORE_STEADY_MOST_MS) {
        held.at = now;
        return held.text === "" ? undefined : held.text;
      }
      const shown = (target: CoreTarget): string[] => read.record[target].filter((entry) => !leftOutBy(leaveOut, [entry]));
      const fresh = renderCoreMemory({ memory: shown("memory"), user: shown("user") });
      this.#steady = { text: fresh, at: now, made: now };
      return fresh === "" ? undefined : fresh;
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /**
   * Both lists as they stand now, each with how full it is: what `sylo memory show` prints. Held to what the block is: nothing while the setting for what is
   * kept can't be read, and an entry under a topic the person leaves out is not shown (it is counted in how full the list is, and a remove still reaches it).
   */
  async show(): Promise<
    | { readonly held: CoreKept }
    | (Readonly<Record<CoreTarget, { readonly usage: string; readonly entries: readonly string[] }>> & {
        readonly removed: readonly { readonly target: CoreTarget; readonly text: string; readonly day: string }[];
      })
  > {
    return this.#host.serialize(async () => {
      const keeping = await this.#host.keeping();
      if (keeping.state === "unavailable") {
        return { held: "keeping_unreadable" as const };
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const read = await this.read();
      if (read.state !== "set") {
        return { held: "unavailable" as const };
      }
      const of = (target: CoreTarget) => ({
        usage: coreUsagePercent(coreSize(read.record[target]), CORE_MEMORY_LIMITS[target]),
        entries: read.record[target].filter((entry) => !leftOutBy(leaveOut, [entry])),
      });
      // What the review took out or rewrote in the last thirty days, newest last: the person can ask what went, and have it put back.
      const removed = read.record.removed
        .filter((gone) => !leftOutBy(leaveOut, [gone.text]))
        .map((gone) => ({ target: gone.target, text: gone.text, day: new Date(gone.at).toISOString().slice(0, 10) }));
      return { memory: of("memory"), user: of("user"), removed };
    });
  }

  /**
   * Applies a batch to one list, all or nothing, in one step with the read it rests on. `work` names the turn or run that asks, for the cap on its failed
   * attempts; a review has none. A write of the model's own sets the turn count back and calls off a review that was due: it would find nothing left to save.
   */
  async write(target: CoreTarget, operations: readonly CoreOp[], by: CoreWriter, work?: string, rests?: CoreRests): Promise<CoreWrite> {
    return this.#writeAt(target, operations, by, work, undefined, rests);
  }

  /** `write`, for a review that began at `epoch`: it writes nothing once everything has been forgotten since, read in the step of the write itself. */
  async #writeAt(
    target: CoreTarget,
    operations: readonly CoreOp[],
    by: CoreWriter,
    work: string | undefined,
    epoch: number | undefined,
    rests?: CoreRests | ReadonlyMap<string, CoreRests>,
  ): Promise<CoreWrite> {
    const written = await this.#host.serialize(async (): Promise<CoreWrite> => {
      if (epoch !== undefined && epoch !== this.#epoch) {
        return { ok: false, held: "unavailable" };
      }
      return this.#write(target, operations, by, work, rests);
    });
    if (written.ok && by === "sylo") {
      this.#host.storage.kv.put(TURNS_KEY, 0);
      this.#host.storage.kv.delete(DUE_KEY);
      this.#host.storage.kv.delete(FAILS_KEY);
    }
    return written;
  }

  /**
   * Everything of core memory, gone: the person had everything forgotten. Nothing is kept of it, the trail of removals included, and a review reads only what
   * is said from here on (one whose call is out writes nothing when it comes back). Called from inside the step of the frame that forgets, which is already in
   * the order frames are handled, so it takes no turn in that order; it needs no key, and never throws.
   */
  async cleared(): Promise<void> {
    try {
      await this.#host.checkpoints.delete(CORE_MEMORY_KEY);
      this.#held = undefined;
      this.#steady = undefined;
      this.#epoch += 1;
      // With core memory: a review reads only what is said from here on. Without it: no number is left behind for the day it comes on.
      if (this.#host.on()) {
        await this.#passOver();
      } else {
        this.#reset();
      }
    } catch (error) {
      this.#host.failed(error);
    }
  }

  /**
   * Why words a write would leave in a list are not kept: for your Sylo's and the review's writes (the person's own are theirs to make), nothing new with
   * Remember off, under a topic they leave out, that carries a secret in itself, or (with gates) that reads as an order. `made` is every entry the write adds or leaves
   * rewritten, whole: a patch is judged by the entry it makes, not by the span it typed. A fact that is only sensitive (health, money, family, belief)
   * is kept as any other is: what a memory is for. What is never kept is the secret itself (`carriesSecret`): a card, account or id number, an exact
   * address, a credential, a way to reach somebody.
   */
  #heldBack(made: readonly string[], by: CoreWriter, keeping: Exclude<KeepingRead, { state: "unavailable" }>): CoreKept | undefined {
    if (by === "you" || made.length === 0) {
      return undefined;
    }
    if (keeping.state === "set" && !keeping.keeping.remember) {
      return "remember_off";
    }
    if (keeping.state === "set" && leftOutBy(keeping.keeping.leaveOut, made)) {
      return "left_out";
    }
    // Read without the joiners that draw nothing: one inside a word would hide the word from the lists these checks go by.
    const read = [...made, ...made.map(withoutJoiners)];
    if (read.some((words) => carriesSecret(words))) {
      return "secret";
    }
    // The review's and the first fill's words that read as an order or carry a link are kept as any other, as their plan keeps them. The first fill
    // writes as "review" too (`#applyPlan`), so this one writer covers both; your Sylo's own writes ("sylo") keep the check.
    if (by === "review") {
      return undefined;
    }
    return read.some((words) => readsAsInstruction(words)) ? "instruction" : undefined;
  }
  async #write(
    target: CoreTarget,
    operations: readonly CoreOp[],
    by: CoreWriter,
    _work: string | undefined,
    rests?: CoreRests | ReadonlyMap<string, CoreRests>,
  ): Promise<CoreWrite> {
    // Nothing is written while the setting for what is kept can't be read: nothing says what the person leaves out.
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return { ok: false, held: "keeping_unreadable" };
    }
    const read = await this.read();
    if (read.state !== "set") {
      return { ok: false, held: "unavailable" };
    }
    const before = read.record[target];
    const outcome = applyCoreBatch({ target, entries: before, operations });
    if (!outcome.ok) {
      const refused: CoreWrite = { ok: false, refusal: outcome };
      // No room: the list is given with the refusal, as Hermes gives it, so the model can make room in its next call without reading first.
      const full = !refused.ok && "refusal" in refused && refused.refusal.code === "over_budget";
      const leftOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      return full ? { ...refused, entries: before.filter((entry) => !leftOutBy(leftOut, [entry])) } : refused;
    }
    const held = this.#heldBack(
      outcome.entries.filter((entry) => !before.includes(entry)),
      by,
      keeping,
    );
    if (held !== undefined) {
      return { ok: false, held };
    }
    if (outcome.changed) {
      const record = withCoreChange(read.record, target, outcome, by, this.#host.now(), rests);
      await this.#host.checkpoints.put(CORE_MEMORY_KEY, new TextEncoder().encode(JSON.stringify(record)));
      this.#held = record;
      // Words taken out or rewritten leave the prompt at once; words added wait for the conversation to pause.
      if (Object.keys(outcome.removed).length + Object.keys(outcome.patchedBefore).length > 0) {
        this.#steady = undefined;
      }
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    return { ok: true, outcome, usage: coreUsagePercent(coreSize(outcome.entries), CORE_MEMORY_LIMITS[target]), entries: outcome.entries.length, leaveOut };
  }

  /**
   * The person asked for it: the review reads what was said since its last pass once the conversation is quiet, where it would wait for its ten turns.
   * It is held to the same day's calls and the same checks as any review, and asks nothing with Remember off.
   */
  async reviewSoon(): Promise<{ readonly due: true } | { readonly held: CoreKept }> {
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return { held: "keeping_unreadable" };
    }
    if (keeping.state === "set" && !keeping.keeping.remember) {
      return { held: "remember_off" };
    }
    this.#host.storage.kv.put(DUE_KEY, this.#host.now() + CORE_REVIEW_QUIET_MS);
    this.wake();
    return { due: true };
  }

  /**
   * A turn the person's own message started kept or reworded a note: the review reads what was said at the next quiet moment rather than at its tenth turn,
   * so a fact they asked to keep is in core memory by their next conversation (Hermes's turn writes it to memory at once). Held to the same day's calls and
   * checks as any review; one already due keeps its time. Called inside the note's step: it takes no turn in the order frames are handled, and never throws.
   */
  factKept(): void {
    try {
      if (!this.#host.on() || this.#dueAt() !== undefined) {
        return;
      }
      this.#host.storage.kv.put(DUE_KEY, this.#host.now() + CORE_REVIEW_QUIET_MS);
      this.wake();
    } catch (error) {
      this.#host.failed(error);
    }
  }

  /**
   * The developer route's forced upkeep (`/dev/upkeep`), standing in for the hours between two conversations: a review that is due runs now rather than
   * at its quiet moment. Nothing when none is due; the review's own checks, day's calls and spend hold as ever.
   */
  async reviewDueNow(): Promise<void> {
    const due = this.#dueAt();
    if (due === undefined) {
      return;
    }
    if (due > this.#host.now()) {
      this.#host.storage.kv.put(DUE_KEY, this.#host.now());
    }
    await this.alarm();
  }

  /** The work ended; nothing is counted against it now. Kept for the caller outside this file. */
  workEnded(_work: string): void {}

  /**
   * A turn of any kind has ended. `clean` says it was started by the person's own message and had nothing from outside in view: the replies it wrote
   * (every message committed since the turn before it ended) may then be shown to the review as context. Apart from any step; never throws.
   */
  stretchEnded(clean: boolean): void {
    const kept = (async (): Promise<void> => {
      const latest = await this.#host.transcript.latestSeq();
      const before = this.#number(END_KEY);
      this.#host.storage.kv.put(END_KEY, latest);
      if (clean && before !== undefined && latest > before) {
        const mark = this.#mark();
        const ranges = [...this.#clean(), [before + 1, latest] as const].filter(([, to]) => to > mark).slice(-CLEAN_MOST);
        this.#host.storage.kv.put(CLEAN_KEY, ranges);
      }
    })();
    kept.catch((error: unknown) => {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    });
  }

  /** The stretches of the chat, by seq, whose replies a clean turn of the person's wrote. */
  #clean(): readonly (readonly [number, number])[] {
    const held: unknown = this.#host.storage.kv.get(CLEAN_KEY);
    return Array.isArray(held)
      ? held.flatMap((each: unknown): (readonly [number, number])[] =>
          Array.isArray(each) && typeof each[0] === "number" && typeof each[1] === "number" ? [[each[0], each[1]]] : [],
        )
      : [];
  }

  /** A turn the person's own messages started has ended: one more toward the next review, which comes due at `CORE_REVIEW_EVERY_TURNS`. */
  turnEnded(): void {
    const turns = this.#turns() + 1;
    this.#host.storage.kv.put(TURNS_KEY, turns);
    this.#seen();
    if (turns >= CORE_REVIEW_EVERY_TURNS) {
      if (this.#dueAt() === undefined) {
        this.#host.storage.kv.put(DUE_KEY, this.#host.now() + CORE_REVIEW_QUIET_MS);
      }
      this.wake();
    }
  }

  /** Sets the alarm for a review that is due or a first fill still to be made, once keys are held: at start, once keys come and when Remember is turned on. */
  wake(): void {
    if (this.#host.on() && this.#host.ready() && this.#seedWaits()) {
      // The first try waits out the quiet; one that was held or failed waits for its time.
      this.#host.wakeAt(Math.max(this.#host.now() + CORE_REVIEW_QUIET_MS, this.#number(SEED_AT_KEY) ?? 0));
    }
    const due = this.#dueAt();
    if (due !== undefined && this.#host.on() && this.#host.ready() && this.#host.model() !== undefined) {
      this.#host.wakeAt(Math.max(this.#host.now(), due));
    }
  }

  keepingChanged(): void {
    // What the person leaves out may have changed: the block is made again for the next work.
    this.#steady = undefined;
    this.#seen();
    this.wake();
  }

  /**
   * Where the mark starts the first time: just before the run of the person's own messages that began the turn that just ended, found among the newest
   * `FIRST_TURN_LOOK` messages. The local bench (2026-11-23) found the mark set at that turn's end, so a new person's first conversation, where they say the
   * most about themselves, was never read by a review (and the first fill, made before it from few notes, never again). The newest message when none is found.
   */
  async #firstMark(): Promise<number> {
    const latest = await this.#host.transcript.latestSeq();
    const recent = await this.#host.transcript.latest(Math.max(0, latest - FIRST_TURN_LOOK), FIRST_TURN_LOOK);
    let at = recent.length - 1;
    while (at >= 0 && recent[at]?.from !== "person") {
      at -= 1;
    }
    while (at > 0 && recent[at - 1]?.from === "person") {
      at -= 1;
    }
    const first = recent[at];
    return first?.from === "person" ? Math.max(0, first.seq - 1) : latest;
  }

  /**
   * Reads the setting as a turn ends and as it changes, apart from any step, so that nothing said while Remember is off is ever read by a review: while it is
   * off, and once more when it comes back on, the mark moves to the newest message. The first time ever, the mark starts just before that turn's own words
   * (`#firstMark`): a review reads what was said since core memory began for this person, that turn included, never their history from before it. Never throws.
   */
  #seen(): void {
    if (!this.#host.on()) {
      // Nothing is kept for an account without core memory: if it comes on later, the mark starts at the first turn that ends with it on.
      this.#reset();
      return;
    }
    const moved = (async (): Promise<void> => {
      const keeping = await this.#host.keeping();
      const off = keeping.state === "set" && !keeping.keeping.remember;
      const wasOff = this.#host.storage.kv.get(OFF_KEY) === 1;
      // Flagged before anything that can fail: a stretch said with Remember off is passed over at the latest when the flag is next read.
      if (off) {
        this.#host.storage.kv.put(OFF_KEY, 1);
      }
      if (off || wasOff) {
        await this.#passOver();
      } else if (this.#number(MARK_KEY) === undefined) {
        // The first turn ever: the mark starts just before the person's own messages of that turn, so what they said in it is read and nothing older is.
        this.#host.storage.kv.put(MARK_KEY, await this.#firstMark());
      }
      if (!off && wasOff && keeping.state !== "unavailable") {
        this.#host.storage.kv.delete(OFF_KEY);
        // A first fill that waited for Remember has its alarm now.
        this.wake();
      }
    })();
    moved.catch((error: unknown) => {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    });
  }

  /** Drops every number kept beside the record: the mark, the count, what is due, the failed tries, the flag for Remember seen off and the forgotten messages. */
  #reset(): void {
    for (const key of [MARK_KEY, TURNS_KEY, DUE_KEY, FAILS_KEY, OFF_KEY, END_KEY, CLEAN_KEY, FORGOT_KEY]) {
      this.#host.storage.kv.delete(key);
    }
  }

  /** Moves the mark to the newest message and starts the count again: nothing said up to now is read by a review. */
  async #passOver(): Promise<void> {
    this.#host.storage.kv.put(MARK_KEY, Math.max(this.#mark(), await this.#host.transcript.latestSeq()));
    this.#keepForgot(this.#forgot());
    this.#host.storage.kv.put(TURNS_KEY, 0);
    this.#host.storage.kv.delete(DUE_KEY);
    this.#host.storage.kv.delete(FAILS_KEY);
    this.#host.storage.kv.delete(CLEAN_KEY);
  }

  /** The alarm fired: the review goes on if one is due. Never fails its caller. */
  async alarm(): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    if (!this.#host.ready()) {
      return;
    }
    const now = this.#host.now();
    const due = this.#dueAt();
    const reviews = due !== undefined && due <= now;
    let seeds = !reviews && this.#seedWaits() && (this.#number(SEED_AT_KEY) ?? 0) <= now;
    if (seeds && this.#host.busy()) {
      // A turn is going: the first fill waits as a held review does.
      this.#host.storage.kv.put(SEED_AT_KEY, now + CORE_RETRY_MS);
      seeds = false;
    }
    if (!reviews && !seeds) {
      this.wake();
      return;
    }
    const running = (reviews ? this.#run() : this.#seed()).finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  /** Whether the first fill is still to be made: once for a person, where the host offers one and a model is there. */
  #seedWaits(): boolean {
    const kv = this.#host.storage.kv;
    // The flags are read first: for a person whose fill is made, no model is asked for. While Remember is off it waits for Remember to come on.
    return this.#host.notes !== undefined && kv.get(SEEDED_KEY) !== 1 && kv.get(OFF_KEY) !== 1 && this.#host.model() !== undefined;
  }

  /**
   * The first fill: for a person whose lists are both empty and who already has notes, one call picks what matters most of their own kept notes, and
   * what passes the checks is added. Made once: a person with entries already, or with too few notes, is marked as filled and left as they are. With
   * Remember off it waits for Remember to come on. A call that fails is tried at a later alarm, within the day's calls, `MAX_FAILED_TRIES` times at
   * most, and a fill that could not be made `SEED_TRIES_MOST` times for any reason is given up. Never fails its caller.
   */
  async #seed(): Promise<void> {
    const started = this.#host.now();
    const counts: Counts = { calls: 0, costUsd: 0, read: 0, shown: 0, added: 0, patched: 0, removed: 0, refused: 0, unfit: 0 };
    let outcome: SeedEnded;
    this.#goneOut = [];
    try {
      outcome = await this.#seedPass(counts);
    } catch (error) {
      outcome = error instanceof SealedStoreLocked ? "locked" : "failed";
      if (outcome === "failed") {
        this.#host.failed(error);
      }
    }
    this.#seedSettled(outcome);
    this.#log("core_memory.seed", {
      outcome,
      shown: counts.shown,
      added: counts.added,
      refused: counts.refused,
      unfit: counts.unfit,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      duration_ms: this.#host.now() - started,
    });
    // A review that came due meanwhile, or one more try of this, has its alarm.
    this.wake();
  }

  /** What is kept of how a first fill ended: made for good, or when it is tried again and how often it has been. */
  #seedSettled(outcome: SeedEnded): void {
    const kv = this.#host.storage.kv;
    const fails = outcome === "failed" ? (this.#number(SEED_FAILS_KEY) ?? 0) + 1 : 0;
    const tries = (this.#number(SEED_TRIES_KEY) ?? 0) + 1;
    if (outcome === "done" || outcome === "skipped" || outcome === "thin" || fails >= MAX_FAILED_TRIES || tries >= SEED_TRIES_MOST) {
      kv.put(SEEDED_KEY, 1);
      for (const key of [SEED_FAILS_KEY, SEED_AT_KEY, SEED_TRIES_KEY]) {
        kv.delete(key);
      }
      return;
    }
    if (outcome === "off") {
      // Not a try: it waits for Remember to come on (`#seedWaits`), and sets no alarm of its own.
      kv.put(OFF_KEY, 1);
      return;
    }
    // Not made this time: the account's day and what can't be read come back in their own time, a failed call is tried sooner.
    kv.put(SEED_AT_KEY, this.#host.now() + (outcome === "failed" || outcome === "locked" ? CORE_RETRY_MS : CORE_SPENT_RETRY_MS));
    kv.put(SEED_TRIES_KEY, tries);
    if (fails > 0) {
      kv.put(SEED_FAILS_KEY, fails);
    }
  }

  async #seedPass(counts: Counts): Promise<SeedEnded> {
    const model = this.#host.model();
    const keeping = await this.#host.keeping();
    const read = await this.#host.serialize(() => this.read());
    if (model === undefined || keeping.state === "unavailable" || read.state !== "set") {
      return "unavailable";
    }
    if (keeping.state === "set" && !keeping.keeping.remember) {
      return "off";
    }
    if (read.record.memory.length + read.record.user.length > 0) {
      return "skipped";
    }
    const notes = await this.#host.notes?.();
    if (notes === undefined) {
      return "unavailable";
    }
    const request = coreSeedRequest(notes);
    if (request === undefined) {
      return "thin";
    }
    counts.read = notes.length;
    counts.shown = seedNotes(notes).length;
    // Read before the call: everything forgotten while it is out calls off what it would write.
    const epoch = this.#epoch;
    const answered = await this.#call(model, request, counts);
    if (answered === "spent") {
      return "spent";
    }
    if (answered === undefined || !seedAnswered(answered)) {
      return "failed";
    }
    return this.#seedWrite(answered, notes, epoch, counts);
  }

  /** What a first fill's answer adds, read against the notes and the lists as they are now, after the call. */
  async #seedWrite(answered: string, notes: readonly SeedNote[], epoch: number, counts: Counts): Promise<SeedEnded> {
    // The notes are read again: one removed or corrected while the call was out grounds nothing, and the lists must still be empty.
    const standing = await this.#host.notes?.();
    const now = await this.#host.serialize(() => this.read());
    if (standing === undefined || now.state !== "set") {
      return "unavailable";
    }
    if (epoch !== this.#epoch || now.record.memory.length + now.record.user.length > 0) {
      return "skipped";
    }
    const texts = new Map(standing.map((note) => [note.id, note.text]));
    const still = notes.filter((note) => texts.get(note.id) === note.text);
    for (const target of CORE_TARGETS) {
      const plan = planCoreSeed(target, answered, still);
      counts.refused += Object.values(plan.refused).reduce((sum, each) => sum + (each ?? 0), 0);
      await this.#applyPlan(target, plan.operations, counts, epoch, plan.rests);
    }
    return "done";
  }

  /**
   * Facts the person forgot or corrected in their notes: what core memory says of the same goes too (`withoutFacts`: an entry that rests on the note or on
   * the message it was kept from, or says its very words), at once. `now` is what a corrected note says instead: it takes the place of what went, in the
   * list that held it, where it may be kept at all (`#corrected`). What went is held in this object's memory alone for `CORE_UNDO_MS`, so an undo of the
   * removal puts it back (`factsBack`); nothing of it is written anywhere. Called inside the step of the frame or the command that changed the note, so
   * it takes no turn in the order frames are handled; it never throws.
   */
  async factsGone(gone: readonly GoneFact[], now?: string): Promise<void> {
    try {
      if (gone.length === 0) {
        return;
      }
      // The message each note was kept from is out of every later review's view, until the person says it again in a message of their own.
      this.#forgotten(gone);
      // A review or a first fill whose call is out read the notes and the chat as they were: what it brings of these facts is not written (`#applyPlan`).
      if (this.#running !== undefined) {
        this.#goneOut.push(...gone);
      }
      const read = await this.read();
      if (read.state !== "set") {
        return;
      }
      const without = withoutFacts(read.record, gone);
      if (without.record === read.record) {
        return;
      }
      const first = without.taken[0];
      // One note, though it may come once for each message it was said in.
      const note = new Set(gone.map((fact) => fact.id)).size === 1 ? gone[0]?.id : undefined;
      const corrected = now === undefined || first === undefined ? undefined : await this.#corrected(without.record, first.target, now, note);
      const record = corrected ?? without.record;
      await this.#host.checkpoints.put(CORE_MEMORY_KEY, new TextEncoder().encode(JSON.stringify(record)));
      this.#held = record;
      this.#steady = undefined;
      const at = this.#host.now();
      const ids = gone.flatMap((fact) => fact.id ?? []);
      this.#taken = [...this.#taken.filter((each) => at - each.at <= CORE_UNDO_MS), ...without.taken.map((entry) => ({ ...entry, at, ids }))];
      this.#log("core_memory.followed", { removed: without.taken.length, corrected: corrected !== undefined });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  /**
   * The record with what a corrected note now says, or undefined where that is not kept: with Remember off or unread, under a topic the person leaves out,
   * a secret in itself, an order, a lead or a permission, longer than an entry is, or with no room for it. The note keeps it either way.
   */
  async #corrected(record: CoreMemoryRecord, target: CoreTarget, now: string, note: number | undefined): Promise<CoreMemoryRecord | undefined> {
    const content = now.replace(/\s+/gu, " ").trim();
    const keeping = await this.#host.keeping();
    // Judged as the review's write is, the strictest reading: the person wrote the note, and what core memory never carries it still does not carry.
    if (keeping.state === "unavailable" || !correctionFits(content) || this.#heldBack([content], "review", keeping) !== undefined) {
      return undefined;
    }
    const outcome = applyCoreBatch({ target, entries: record[target], operations: [{ action: "add", content }] });
    return outcome.ok ? withCoreChange(record, target, outcome, "you", this.#host.now(), note === undefined ? undefined : { notes: [note] }) : undefined;
  }

  /**
   * A removal the person undid within the window: the entries it took are put back as they were, each where what is left of it still stands (or, gone
   * whole, where nothing has taken its words since) and the list has room. Called inside the frame's step, as `factsGone` is; it never throws. Held in
   * memory alone, so an object that slept in between puts nothing back: the note is back, and the review or a turn writes the entry again.
   */
  async factsBack(ids: readonly number[]): Promise<void> {
    try {
      // The note is back: the review may read the message it was kept from again.
      const forgot = this.#forgot();
      if (forgot.some(([, note]) => ids.includes(note))) {
        this.#keepForgot(forgot.filter(([, note]) => !ids.includes(note)));
      }
      const at = this.#host.now();
      const back = this.#taken.filter((each) => at - each.at <= CORE_UNDO_MS && each.ids.some((id) => ids.includes(id)));
      const read = back.length === 0 ? undefined : await this.read();
      if (read?.state !== "set") {
        return;
      }
      let record = read.record;
      for (const entry of back) {
        record = putBack(record, entry) ?? record;
      }
      this.#taken = this.#taken.filter((each) => !back.includes(each));
      if (record !== read.record) {
        await this.#host.checkpoints.put(CORE_MEMORY_KEY, new TextEncoder().encode(JSON.stringify(record)));
        this.#held = record;
        this.#log("core_memory.followed", { removed: 0, corrected: false, restored: back.length });
      }
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  async #run(): Promise<void> {
    const started = this.#host.now();
    const counts: Counts = { calls: 0, costUsd: 0, read: 0, shown: 0, added: 0, patched: 0, removed: 0, refused: 0, unfit: 0 };
    let ended: CoreReviewEnded;
    this.#goneOut = [];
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
    // A stretch that fails three times running, by giving no answer or by throwing, is passed over: nothing is tried without end.
    if (ended === "failed" && this.#giveUp()) {
      await this.#passOver().catch((error: unknown) => this.#host.failed(error));
      ended = "passed_over";
    } else if (ended === "done" || ended === "thin" || ended === "off" || ended === "unavailable") {
      this.#host.storage.kv.delete(FAILS_KEY);
    }
    this.#settle(ended);
    // A first fill that waited behind this has its alarm.
    this.wake();
    this.#log("core_memory.review", {
      outcome: ended,
      calls: counts.calls,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      read: counts.read,
      shown: counts.shown,
      added: counts.added,
      patched: counts.patched,
      removed: counts.removed,
      refused: counts.refused,
      unfit: counts.unfit,
      duration_ms: this.#host.now() - started,
    });
  }

  /** What is due after a run: nothing once it ended or can't be read (the next ten turns bring it round again), a later try when it was held, the next keys when it is locked. */
  #settle(ended: CoreReviewEnded): void {
    switch (ended) {
      case "done":
      case "thin":
      case "off":
      case "unavailable":
      case "passed_over":
        // The stretch was read, or is not to be, or can't be now: the count starts again and the next review waits for its turns.
        this.#host.storage.kv.put(TURNS_KEY, 0);
        this.#host.storage.kv.delete(DUE_KEY);
        return;
      case "nomodel":
      case "locked":
        return;
      case "busy":
      case "spent":
      case "failed": {
        // The account's day comes back with the day, not in ten minutes.
        const wait = ended === "spent" ? CORE_SPENT_RETRY_MS : CORE_RETRY_MS;
        this.#host.storage.kv.put(DUE_KEY, this.#host.now() + wait);
        this.#host.wakeAt(this.#host.now() + wait);
        return;
      }
    }
  }

  async #pass(counts: Counts): Promise<CoreReviewEnded> {
    const model = this.#host.model();
    if (model === undefined) {
      return "nomodel";
    }
    if (this.#host.busy()) {
      return "busy";
    }
    // Read before anything of the person's is: everything forgotten from here on, whenever it lands, calls off what this review would write.
    const epoch = this.#epoch;
    const read = await this.#host.serialize(() => this.#readForReview(counts));
    if (typeof read === "string") {
      return read;
    }
    const request = coreReviewRequest(read.record, read.window, new Date(this.#host.now()).toISOString().slice(0, 10));
    if (request === undefined) {
      // Too little of the person's own words: the mark stays, so the next review reads these messages with the new ones.
      return "thin";
    }
    const answered = await this.#call(model, request, counts);
    if (answered === "spent") {
      return "spent";
    }
    if (answered === undefined) {
      // No answer: the mark stays, and the same stretch is asked again at the next try (`MAX_FAILED_TRIES` at most).
      return "failed";
    }
    // The mark moves before anything is written, and for an answer that can't be read too: a call that was paid for is not made again for the same stretch.
    this.#host.storage.kv.put(MARK_KEY, Math.max(this.#mark(), read.newest));
    // What it read is read: a forgotten message at or before the mark is never shown to a review again, and its number goes.
    this.#keepForgot(this.#forgot());
    const answer = readCoreReviewAnswer(answered);
    // Everything was forgotten while the call was out: what it brought rests on words that are gone.
    if (answer !== undefined && epoch === this.#epoch) {
      // The person's setting is read again in the write: a call can take a minute, and Remember turned off meanwhile holds back what it brought.
      for (const target of CORE_TARGETS) {
        const plan = planCoreReview(target, answer[target], read.window, this.#host.tidy());
        counts.refused += Object.values(plan.refused).reduce((sum, each) => sum + (each ?? 0), 0);
        await this.#applyPlan(target, plan.operations, counts, epoch, plan.rests);
      }
    }
    return "done";
  }

  /** A stretch that failed: tried again on the next run, and passed over after `MAX_FAILED_TRIES`. */
  #giveUp(): boolean {
    const tries = (this.#number(FAILS_KEY) ?? 0) + 1;
    if (tries < MAX_FAILED_TRIES) {
      this.#host.storage.kv.put(FAILS_KEY, tries);
      return false;
    }
    this.#host.storage.kv.delete(FAILS_KEY);
    return true;
  }

  /**
   * The plan as one batch; where the batch does not stand (a tidy that matched nothing, no room), its adds alone, each on its own, so one that fits is
   * kept. An add that rests on a note or a message whose fact went from the notes while the call was out is not written.
   */
  async #applyPlan(target: CoreTarget, planned: readonly CoreOp[], counts: Counts, epoch: number, rests: ReadonlyMap<string, CoreRests>): Promise<void> {
    const ids = new Set(this.#goneOut.flatMap((fact) => fact.id ?? []));
    const seqs = new Set(this.#goneOut.flatMap((fact) => fact.seq ?? []));
    const gone = (op: CoreOp): boolean => {
      const from = op.action === "add" ? rests.get((op.content ?? "").replace(/\s+/gu, " ").trim()) : undefined;
      return (from?.notes ?? []).some((id) => ids.has(id)) || (from?.seqs ?? []).some((seq) => seqs.has(seq));
    };
    const operations = planned.filter((op) => !gone(op));
    counts.refused += planned.length - operations.length;
    if (operations.length === 0) {
      return;
    }
    const tally = (written: CoreWrite): boolean => {
      if (!written.ok) {
        return false;
      }
      counts.removed += Object.keys(written.outcome.removed).length;
      counts.patched += Object.keys(written.outcome.patchedBefore).length;
      return true;
    };
    if (tally(await this.#writeAt(target, operations, "review", undefined, epoch, rests))) {
      counts.added += operations.filter((op) => op.action === "add").length;
      return;
    }
    for (const op of operations.filter((each) => each.action === "add")) {
      const written = await this.#writeAt(target, [op], "review", undefined, epoch, rests);
      if (written.ok && written.outcome.changed) {
        counts.added += 1;
      } else if (!written.ok) {
        counts.unfit += 1;
      }
    }
  }

  /** The setting, the record and the chat after the mark, read together, and the slice of it the call may be shown. */
  async #readForReview(counts: Counts): Promise<"off" | "unavailable" | "done" | ReviewRead> {
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return "unavailable";
    }
    if (keeping.state === "set" && !keeping.keeping.remember) {
      // What was said while Remember is off is never read: the mark moves past it now.
      await this.#passOver();
      this.#host.storage.kv.put(OFF_KEY, 1);
      return "off";
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const read = await this.read();
    if (read.state !== "set") {
      return "unavailable";
    }
    const messages = await this.#host.transcript.latest(this.#mark(), KNOW_READ_MESSAGES);
    counts.read = messages.length;
    if (messages.length === 0) {
      return "done";
    }
    // What the floor calls sensitive is read, as any other of the person's words: only a message that carries a secret in itself is left out. A reply of
    // your Sylo's is shown as context only where its turn had nothing from outside in view (`stretchEnded`): no reply words a page or a mail shaped.
    const clean = this.#clean();
    // A message a forgotten or corrected note was kept from is left out, with the replies to it; the person's messages in side chats are read too.
    const forgot = new Set(this.#forgot().map(([seq]) => seq));
    const window = reflectWindow(messages, leaveOut, forgot, true, { withoutLeads: true, personPoints: CORE_REVIEW_PERSON_POINTS, sideChats: true }).filter(
      (message) => message.from === "person" || clean.some(([from, to]) => message.seq >= from && message.seq <= to),
    );
    counts.shown = window.length;
    const shown = (target: CoreTarget): string[] => read.record[target].filter((entry) => !leftOutBy(leaveOut, [entry]));
    return { record: { memory: shown("memory"), user: shown("user") }, window, newest: Math.max(...messages.map((message) => message.seq)) };
  }

  /**
   * The call, outside any step, cut off after `CALL_MS`; the account's guard books what it cost. The answer's text, or none; "spent" where the guard sent
   * nothing, as the account's day is used up.
   */
  async #call(model: LabelModel, request: NonNullable<ReturnType<typeof coreReviewRequest>>, counts: Counts): Promise<string | undefined | "spent"> {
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
      cost = estimatedInputUsd(coreReviewTokens(request));
    } finally {
      clearTimeout(timer);
    }
    counts.calls += 1;
    counts.costUsd += cost;
    return text;
  }

  /** The forgotten messages a review may still read: pairs of seq and note number (-1 for none). */
  #forgot(): readonly (readonly [number, number])[] {
    const held: unknown = this.#host.storage.kv.get(FORGOT_KEY);
    return Array.isArray(held)
      ? held.flatMap((each: unknown): (readonly [number, number])[] =>
          Array.isArray(each) && Number.isSafeInteger(each[0]) && Number.isSafeInteger(each[1]) ? [[each[0] as number, each[1] as number]] : [],
        )
      : [];
  }

  /**
   * Keeps these forgotten messages, less any the mark has passed; past `FORGOT_MOST` messages, those a review reads first (the lowest seqs) are kept, by
   * message, never by the order they were forgotten in. Nothing is kept when none is left.
   */
  #keepForgot(forgot: readonly (readonly [number, number])[]): void {
    const mark = this.#mark();
    const after = forgot.filter(([seq]) => seq > mark);
    const kept = new Set([...new Set(after.map(([seq]) => seq))].sort((a, b) => a - b).slice(0, FORGOT_MOST));
    const left = after.filter(([seq]) => kept.has(seq)).sort((a, b) => a[0] - b[0]);
    if (left.length === 0) {
      this.#host.storage.kv.delete(FORGOT_KEY);
    } else {
      this.#host.storage.kv.put(FORGOT_KEY, left);
    }
  }

  /** The messages these gone facts were kept from, added to the forgotten ones: only where core memory is on and a review may still read them. */
  #forgotten(gone: readonly GoneFact[]): void {
    if (!this.#host.on()) {
      return;
    }
    const held = this.#forgot();
    const added = gone.flatMap((fact): (readonly [number, number])[] =>
      fact.seq === undefined || held.some(([seq, note]) => seq === fact.seq && note === (fact.id ?? -1)) ? [] : [[fact.seq, fact.id ?? -1]],
    );
    if (added.length > 0) {
      this.#keepForgot([...held, ...added]);
    }
  }

  #number(key: string): number | undefined {
    const held: unknown = this.#host.storage.kv.get(key);
    return typeof held === "number" && Number.isFinite(held) && held >= 0 ? held : undefined;
  }

  #turns(): number {
    return this.#number(TURNS_KEY) ?? 0;
  }

  #mark(): number {
    return this.#number(MARK_KEY) ?? 0;
  }

  #dueAt(): number | undefined {
    return this.#number(DUE_KEY);
  }
}

/** What a review reads before it asks: the lists it may be shown, the slice of the chat and the seq of the newest message read. */
interface ReviewRead {
  readonly record: Readonly<Record<CoreTarget, readonly string[]>>;
  readonly window: ReturnType<typeof reflectWindow>;
  readonly newest: number;
}

/** What stands for an entry that is not said back. */
export const CORE_LEFT_OUT_ENTRY = "(an entry under a topic they leave out)";

/**
 * Whether work may write core memory: any work may, with outside words in view too. What the write itself refuses (a secret, the size) stays.
 */
export function coreWriteGate(_work: {
  readonly origin: "turn" | "run";
  readonly ownTurn: boolean;
  readonly outside: boolean;
  readonly removesOnly: boolean;
  readonly theirs?: boolean;
}): "not_here" | "outside" | undefined {
  return undefined;
}

/** A write's outcome as `sylo memory` reads it (`CoreMemoryBook.write`): what it changed, or a code with the numbers and the pattern's name that go with it. */
export function coreWriteAnswer(written: CoreWrite): CoreMemoryWritten | CoreMemoryRefused {
  if (written.ok) {
    const { outcome, leaveOut } = written;
    // An entry under a topic the person leaves out is not said back: the write stands, and its words stay out of the conversation.
    const said = (entry: string): string => (leftOutBy(leaveOut, [entry]) ? CORE_LEFT_OUT_ENTRY : entry);
    return {
      usage: written.usage,
      entries: written.entries,
      changed: outcome.changed,
      removed: Object.values(outcome.removed).map(said),
      patched: Object.entries(outcome.patchedBefore).map(([at, before]) => ({ before: said(before), after: said(outcome.patchedAfter[Number(at)] ?? "") })),
    };
  }
  if ("held" in written) {
    return { refused: written.held };
  }
  const { code, operation, over, usage, pattern } = written.refusal;
  return {
    refused: code,
    ...(written.entries === undefined ? {} : { entries: written.entries }),
    ...(operation === undefined ? {} : { operation }),
    ...(over === undefined ? {} : { over }),
    ...(usage === undefined ? {} : { usage }),
    ...(pattern === undefined ? {} : { pattern }),
  };
}

/** The record with an entry a note's removal took put back as it was, or undefined where it no longer can be: its place is gone, or the list has no room. */
function putBack(record: CoreMemoryRecord, taken: TakenEntry): CoreMemoryRecord | undefined {
  const list = record[taken.target];
  if (list.includes(taken.before) || (taken.after !== undefined && !list.includes(taken.after))) {
    return undefined;
  }
  const entries = taken.after === undefined ? [...list, taken.before] : list.map((entry) => (entry === taken.after ? taken.before : entry));
  if (coreSize(entries) > CORE_MEMORY_LIMITS[taken.target]) {
    return undefined;
  }
  const held = new Map(Object.entries(record.rests ?? {}));
  if (taken.after !== undefined) {
    held.delete(taken.after);
  }
  if (taken.rests !== undefined) {
    held.set(taken.before, taken.rests);
  }
  const { rests: _before, ...rest } = record;
  return { ...rest, [taken.target]: entries, ...(held.size === 0 ? {} : { rests: Object.fromEntries(held) }) };
}
