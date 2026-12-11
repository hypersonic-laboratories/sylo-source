// The memory sweep: your Sylo notices what the person says about themselves in passing ("my favourite beer is Guinness"), out of every turn
// (client protocol, rules 467 to 477). A sweep reads a batch of the person's own messages of one thread since that thread's checkpoint, makes
// one structured call of the background model with no tools, and keeps the facts the call found that the loop's checks (`@sylo/loop/sweep`)
// leave standing: each grounded on an exact quote of the message its seq names, written through the notes' own gate as `sylo` with the
// message's source. Nothing here decides what is a fact, and nothing here keeps or logs a message, a quote, a fact's words or a subject's name:
// the log holds counts, codes, durations and spend.
//
// - A subject a quote does not write is grounded on the person's own words of the thread around the batch, read from the transcript in the step that
//   writes (`SWEEP_SCOPE_BEFORE`/`AFTER` messages either side, through the same `#readable` as the batch). They only ground a subject: they are never a
//   fact's source, never sent to the model, and never move the checkpoint. The nightly mode shares the write step, so it is grounded the same way.
// - The checkpoint (`Checkpoint`: per thread, the seq swept through) is a sealed record of the store's (`checkpoints`), moved only in the step
//   that writes a sweep's results and only to the messages the request held. A sweep that is abandoned, fails or finds the store changed
//   under it moves nothing and writes nothing: the same messages are read again whole.
// - Never in the way of a turn: it starts only when no turn works, and a turn starting (`interrupt`), or other work coming due (`yielding`,
//   polled every `WATCH_MS`), cuts the call going at once and drops its answer. It never waits for a turn and never asks for a key release;
//   with no keys it reads nothing and the messages wait for the session that brings them.
// - It starts (`SweepStart`): quiet for `SWEEP_QUIET_MS` with a message waiting (the object's alarm), when the last client has left (inside the
//   idle tail), when `SWEEP_BATCH_AT` wait, and when a client connects with some waiting.
//   With the nightly mode on (`SweepHost.night`, `MEPEDIA_WRITER=2`) it starts once a night instead, on the same alarm that writes the pages, ahead of the
//   filing step: the person's messages of the day are read thread by thread behind the checkpoint, and none of the starts above fires. A day with no
//   message of theirs sets no night, so it makes no call. A thread's whole closed day is one call, a larger day several in order; the checkpoint moves only in the step that writes, so a night cut off or repeated reads no
//   message twice and writes nothing twice.
// - The account's day (`account-spend.ts`, through the guard its model is built on) is the one limit: a call the guard sends nothing for, as the day is
//   used up, ends the sweep `spent` and the checkpoint holds until the day rolls; a sweep whose last call fitted still writes. It keeps no day of its own.
// - A message a note the person removed was said in, and your Sylo's replies to it, are read by no sweep (`SweepHost.unsaid`, `RemovedNotes`): nothing of a
//   note they removed is noted again from where it was said, as the batch or as the conversation around it.
// - Silent: no message, no step and no receipt for the transcript. Its changes are told as any note change is, with the cause `sweep`.

import type { ResponseSchema } from "@sylo/loop/ask-readable";
import { isChipsText } from "@sylo/loop/chips";
import { dayKey, estimatedInputUsd } from "@sylo/loop/extract";
import type { SourceOrigin } from "@sylo/loop/sources";
import {
  type CheckpointStore,
  type Committed,
  importLine,
  type KeepingRead,
  MAX_NOTES,
  type Note,
  type NoteStore,
  type TranscriptStore,
  theirWords,
} from "@sylo/loop/store";
import {
  advanced,
  type Checkpoint,
  EMPTY_CHECKPOINT,
  keepableMessages,
  readCheckpoint,
  repliesTo,
  SWEEP_BATCH_AT,
  SWEEP_DAY_MESSAGES,
  SWEEP_MAX_MESSAGES,
  SWEEP_QUIET_MS,
  SWEEP_SCOPE_AFTER,
  SWEEP_SCOPE_BEFORE,
  type SweepAnswer,
  type SweepMessage,
  type SweepRequest,
  type SweepStart,
  sweepDue,
  sweepReads,
  sweepRequest,
  toSweep,
  unswept,
} from "@sylo/loop/sweep";
import type { ToldItem } from "@sylo/loop/told";
import type { Detail, DetailChange, WriteOrigin } from "@sylo/protocol/client/details";
import { estimateTokens } from "@sylo/protocol/tokens";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import { daySpent, type LabelModel } from "./note-labels.ts";
import type { PassBudget } from "./pass-budget.ts";
import { Unsaid } from "./removed-notes.ts";
import type { RemovedValues } from "./removed-values.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import {
  askBatch,
  emptyWrote,
  judgeGuesses,
  knownOf,
  memoryOf,
  nearOf,
  partialOf,
  type StepCall,
  type StepCaller,
  type SweepNotes,
  type WritePolicy,
  type Wrote,
  writeAnswer,
} from "./sweep-step.ts";
import { askTold, writeTold } from "./told-pass.ts";

/** How often a sweep going looks for a turn or other work coming due, to cut its call off: well inside the 2 seconds rule 470 allows. */
export const WATCH_MS = 400;
/** The most sweeps one start chains while messages wait, so one start never holds the object for long: it paces, as what is left is read by the next start. */
const CHAIN_MAX = 10;
/** The most messages of the transcript one look reads: the newest after the lowest checkpoint. */
const LOOK_MESSAGES = 1500;
/** A batch whose call or answer failed this many times in a row waits for the next day: a message the call cannot read must not spend every day. */
const FAILS_BEFORE_DAY = 3;
const DAY_MS = 24 * 60 * 60_000;

/** The sealed record the checkpoint is kept in. */
const CHECKPOINT_KEY = "sweep";
/** When a start by quiet is due: a time alone. */
const DUE_KEY = "sweep.due";
/** When the person's last message or turn's end was: a time alone, for the quiet. */
const ACTIVITY_KEY = "sweep.activity";
/** When the lab quiet pass is due, beside the night's due time: a time alone. */
const QUIET_DUE_KEY = "sweep.quiet.due";
/** The fewest messages of the person's in one thread, past its checkpoint, that a quiet pass in lab's nightly mode starts for. */
export const QUIET_MIN_MESSAGES = 4;
/** The batch that failed and how many times in a row: a thread id and numbers. */
const FAILS_KEY = "sweep.fails";
/**
 * The batch whose answer was cut off before it covered a message, and how many messages the next try may hold: half of what was cut. A thread id and
 * numbers. A batch of one message that cuts is let go (`wrote.lost`), so a message can cost at most `log2(SWEEP_MAX_MESSAGES)` more calls (`log2(SWEEP_DAY_MESSAGES)` in lab's whole day).
 */
const CUTS_KEY = "sweep.cuts";
/** The seqs of the person's messages written for a sheet on their device (a login or a card): numbers alone, the newest `VAULT_BOUND_KEPT`. */
const VAULT_BOUND_KEY = "sweep.vault";
const VAULT_BOUND_KEPT = 200;

export type { SweepNotes };

export interface SweepHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  /** The sealed records the checkpoint is kept in. */
  readonly checkpoints: CheckpointStore;
  readonly transcript: Pick<TranscriptStore, "heads" | "bySeqs" | "latestSeq" | "around">;
  /** Where a message source is made lazily (`sourceFor`), to cite it from a fact that already exists. */
  readonly sources: { readonly sourceFor: (origin: SourceOrigin, at: number) => Promise<{ readonly source: string }> };
  /** The notes, read in the order frames are handled by the caller (`serialize`). */
  readonly notes: Pick<NoteStore, "list">;
  /**
   * Whether your Sylo's message `seq` may hold a sensitive fact: written by work that read or wrote one, or before a fact turned sensitive. Such a
   * reply is never given to the model that files notes (rule 372). None is when absent.
   */
  readonly sensitiveReply?: (seq: number) => boolean;
  /** Runs `task` in the order frames are handled with the notes as the sweep writes them in `thread` (main when undefined): one step, told as the sweep's. */
  /** One step of the announcing notes (`AnnouncingNotes.step`): the notes a sweep writes through, with the told add (`ToldAdd`). */
  readonly step: <T>(thread: string | undefined, task: (notes: SweepNotes & { readonly addTold: NoteStore["add"] }) => Promise<T>) => Promise<T>;
  /** Runs `task` in the order frames are handled: every read of the store here goes through it, and no model call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly keeping: () => Promise<KeepingRead>;
  /** The marker of the store the note ids belong to now (rule 138). */
  readonly marker: () => string;
  /** What changes whenever the notes do: the cached view of them lasts while it holds. */
  readonly stamp: () => string;
  /** The model a sweep calls, read when one starts; undefined where none is configured, when nothing is ever due. Background work. */
  readonly model: () => LabelModel | undefined;
  /** Whether the store can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Whether a turn works now. */
  readonly turning: () => boolean;
  /** Whether other work of the person's is due now and a sweep going gives way to it (an alarm due within a moment). */
  readonly yielding?: () => boolean;
  /**
   * The seqs of the person's messages that wait for a turn to answer them (not yet taken by one). A sweep leaves them, and everything after, to the
   * turn: what a turn does with a message (a sheet opened for a login or a card, rule 824) is known only once it has run. Defaults to none.
   */
  readonly waiting?: () => Promise<readonly number[]>;
  /** The person's own name as the profile holds it now. */
  readonly personName: () => string | undefined;
  /**
   * The other names the person has given, from their Personal Info (a full or legal name): a subject that is one of them is the person themselves, as
   * their own name is. None while they can't be read.
   */
  readonly ownNames?: () => Promise<readonly string[]>;
  /**
   * The ids of the facts nearest `text` by meaning, best first and never a sensitive one (`MemoryIndexDesk.relatedFactIds`): a call outside the order
   * frames are handled in, because it embeds the text. None where there is no index; a throw is the same as none.
   */
  readonly relatedFactIds?: (text: string, limit: number) => Promise<readonly number[]>;
  /** The person's local day at a time, `YYYY-MM-DD`: a fact is dated by the day its message was written. */
  readonly dayOf?: (at: number) => Promise<string>;
  /**
   * Whether a model is configured, asked without a word in the log. The places that only decide whether to start (a close, a connection, a turn's
   * end) ask this; the model itself is asked for when a sweep starts. Defaults to whether `model` gives one.
   */
  readonly available?: () => boolean;
  /**
   * The first night (04:00 local, spread by the person's own jitter) strictly after `after`, where memory is captured once a night (`MEPEDIA_WRITER=2`,
   * the same switch as the nightly pages); undefined where it is captured as the person talks. In the nightly mode no quiet time, batch, close or
   * connection starts a sweep: the person's messages wait for the night, and a night with none of them waiting makes no call.
   */
  readonly night?: (after: number) => number | undefined;
  /**
   * Whether the nightly mode also starts one bounded quiet pass after a conversation goes quiet, as lab does: for a thread with `QUIET_MIN_MESSAGES` or more
   * of the person's past its checkpoint, a quiet time after their last message, with the same checkpoint as the night. Only read
   * where `night` is set; absent or false, no quiet pass runs and the night is the only start.
   */
  readonly quietPass?: () => boolean;
  /**
   * Whether the hourly upkeep (`MemoryUpkeep`) owns the quiet pass's cadence, as lab does: the pass has no due time of its own, starts for one message in a thread (not
   * `QUIET_MIN_MESSAGES`); only `catchUp` starts it. Read where `night` and `quietPass` are set.
   */
  readonly hourlyUpkeep?: () => boolean;
  readonly gluedCodes?: () => boolean;
  /** A message came or a turn ended while the hourly upkeep is on: the upkeep decides when it is due. */
  readonly upkeepSoon?: () => void;
  readonly wholeDay?: () => boolean;
  readonly storedVoice?: () => boolean;
  readonly keepsDetails?: () => boolean;
  /**
   * The told pass: which of your Sylo's replies `seqs` in `thread` were written by a turn that had outside content in view, or that the record no longer
   * holds (`OutsideReplies`, failing closed). A told note from one of them is outside. Absent, every reply is.
   */
  readonly outsideReplies?: (thread: string | undefined, seqs: readonly number[]) => Promise<ReadonlySet<number>>;
  readonly standingTastes?: () => boolean;
  /** Sets the object's alarm for `at`, unless an earlier one is set. */
  readonly wakeAt: (at: number) => void;
  /** Keeps the object at work until `work` settles. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
  /** The budget of the pass going now: a chain of sweeps stops between sweeps once it is over. Absent where none is counted. */
  readonly budget?: () => PassBudget;
  /** A sweep wrote facts: the pages they name may want their articles written. */
  readonly wrote?: () => void;
  /** Keeps a detail the person said, as `sylo details add` would; none where the details can't be kept. */
  readonly keepDetail?: (change: DetailChange, origin?: WriteOrigin) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
  /** The details Personal Info holds now, none while they can't be read: a fact that states one is no note (rule 832). */
  readonly ownDetails?: () => Promise<readonly Detail[] | undefined>;
  /** The values the person took out of Personal Info: a fact that holds one is neither a note nor a source of one. Absent: none. */
  readonly removed?: () => Promise<RemovedValues>;
  /**
   * The messages the notes the person removed were said in, and your Sylo's replies to them (`RemovedNotes`): no sweep reads one, as the batch or as the
   * conversation around it, so nothing of a note they removed is noted again from where it was said. Throws what the store throws. Absent: none.
   */
  readonly unsaid?: () => Promise<Unsaid>;
  /** A call that threw, for the error tracker: what it throws holds nothing of the request. */
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
  /** When it is for the person, where a local dev clock sets it apart from `now` (`/dev/clock`): what is past or still to come is read from it. `now` when absent. */
  readonly today?: () => number;
}

/** Why a sweep ended. */
export type SweepEnded = "done" | "idle" | "off" | "unavailable" | "locked" | "busy" | "spent" | "aborted" | "failed" | "moved" | "gone" | "nomodel";

interface Loaded {
  readonly checkpoint: Checkpoint;
  readonly messages: readonly SweepMessage[];
  readonly latest: number;
  /** A message was left out because it waits for its turn: the look is not clean, the turn's end looks again. */
  readonly held: boolean;
}

interface Prepared {
  readonly marker: string;
  readonly thread: string | undefined;
  readonly checkpoint: Checkpoint;
  readonly through: number;
  /** The seq of the first message the batch was taken from, which names it for `CUTS_KEY`. */
  readonly first: number;
  readonly request: SweepRequest;
  readonly skipped: number;
  /** The version of each fact the request showed, to refuse an update of one that changed meanwhile. */
  readonly versions: ReadonlyMap<number, number>;
  /** Lab: your Sylo's replies to the batch's messages, each with the message it answers, for the told pass (`told-pass.ts`). */
  readonly replies: readonly ToldSource[];
}

/** One of your Sylo's replies the told pass reads: its seq and words, and the person's message it answers. */
interface ToldSource {
  readonly seq: number;
  readonly text: string;
  readonly before: SweepMessage;
}

/**
 * Your Sylo's replies to the messages `included` holds, in one thread's messages in seq order: each reply after one of them and before the person's next
 * message, with the message it answers. What the told pass reads. A reply to a message the batch does not hold is left to the batch that holds it.
 */
function toldSourcesOf(messages: readonly SweepMessage[], included: readonly SweepMessage[]): ToldSource[] {
  const taken = new Set(included.map((message) => message.seq));
  const sources: ToldSource[] = [];
  let before: SweepMessage | undefined;
  for (const message of [...messages].sort((a, b) => a.seq - b.seq)) {
    if (message.from === "person") {
      before = taken.has(message.seq) ? message : undefined;
    } else if (before !== undefined) {
      sources.push({ seq: message.seq, text: message.text, before });
    }
  }
  return sources;
}

interface View {
  readonly stamp: string;
  readonly notes: readonly Note[];
}

export class SweepDesk {
  /** How many told notes the batch's write kept (`told-pass.ts`), for its log line and the index's nudge. */
  #toldKept = 0;

  readonly #host: SweepHost;
  readonly #log: Log;
  /** The chain on its way, if one is: one sweep at a time. */
  #running: Promise<void> | undefined;
  /** The fewest messages of one thread the sweep going may take (a quiet pass in the nightly mode); 0 for any. Only set while a sweep runs, which is one at a time. */
  #minThread = 0;
  /** How the last chain ended, for `catchUp`. */
  #lastEnded: SweepEnded = "idle";
  #controller: AbortController | undefined;
  /** A call of the sweep going was refused by the account's guard, as the day is used up: no other is made, and the sweep ends `spent`. */
  #spent = false;
  /** The look that found nothing waiting: the transcript's newest seq and the checkpoint then. Skips reading the transcript again until either moves. */
  #clean: { readonly latest: number; readonly checkpoint: string } | undefined;
  #view: View | undefined;
  /** The end of the last task that held the checkpoint's lock. */
  #lock: Promise<void> = Promise.resolve();

  constructor(host: SweepHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * Marks the person's message `seq` as written for the sheet of a login or a card their Sylo opened on their device in the turn that answered it:
   * what they typed there, a username or a card's name, belongs to that Vault entry and is never read for facts (the commands spec, rule 163). The
   * seq alone is kept, never a word of the message.
   */
  vaultBound(seq: number): void {
    const bound = this.#vaultBound();
    if (!bound.includes(seq)) {
      this.#host.storage.kv.put(VAULT_BOUND_KEY, [...bound, seq].slice(-VAULT_BOUND_KEPT));
      this.#clean = undefined;
    }
  }

  #vaultBound(): readonly number[] {
    const kept = this.#host.storage.kv.get<unknown>(VAULT_BOUND_KEY);
    return Array.isArray(kept) ? kept.filter((seq): seq is number => typeof seq === "number") : [];
  }

  /** Whether a model is configured; nothing is logged for asking. */
  #has(): boolean {
    return this.#host.available === undefined ? this.#host.model() !== undefined : this.#host.available();
  }

  /** Whether a sweep is going now. */
  get running(): boolean {
    return this.#running !== undefined;
  }

  /** The keys went: what was read with them goes, and a sweep going is cut off. */
  forget(): void {
    this.#view = undefined;
    this.#clean = undefined;
    this.#controller?.abort();
  }

  /** A turn is starting: a sweep going is abandoned at once, its call cut off, its answer dropped. A turn never waits for this. */
  interrupt(): void {
    this.#controller?.abort();
  }

  /** The person said something or a turn ended: a sweep comes due once it is quiet for `SWEEP_QUIET_MS`. */
  soon(): void {
    if (!this.#has()) {
      return;
    }
    const now = this.#host.now();
    this.#host.storage.kv.put(ACTIVITY_KEY, now);
    const night = this.#host.night?.(now);
    if (night === undefined) {
      this.#host.storage.kv.put(DUE_KEY, now + SWEEP_QUIET_MS);
    } else {
      // A day with a message of the person's is a day the night reads; one that is already due earlier (a retry) stays.
      const due = this.#due();
      if (due === undefined || due > night) {
        this.#host.storage.kv.put(DUE_KEY, night);
      }
      if (this.#hourly()) {
        this.#host.upkeepSoon?.();
      } else {
        this.#host.storage.kv.put(QUIET_DUE_KEY, now + SWEEP_QUIET_MS);
      }
    }
    this.wake();
  }

  /**
   * Sets the alarm for a sweep due, once keys are held: at start and once keys come. The alarm never wakes an object for itself, so nothing
   * is armed without keys, and a sweep due waits for the next session.
   */
  wake(): void {
    const dues = [this.#due(), this.#quietDue()].filter((at): at is number => at !== undefined);
    if (dues.length > 0 && this.#host.ready() && this.#has()) {
      this.#host.wakeAt(Math.min(...dues));
    }
  }

  /** The alarm fired: a sweep due runs now, and the object is kept at work until it ends. Never fails its caller. */
  async alarm(): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    const due = this.#due();
    const quiet = this.#quietDue();
    if ((due === undefined && quiet === undefined) || !this.#host.ready() || !this.#has()) {
      return;
    }
    const now = this.#host.now();
    if (due === undefined || due > now) {
      if (quiet !== undefined && quiet <= now && this.#host.night?.(now) !== undefined) {
        // The night is not due: a conversation that went quiet is read by its own bounded pass, never the night's.
        await this.#start("quiet");
        return;
      }
      // Another desk's alarm came first and spent the object's one alarm: set it again for this sweep.
      this.wake();
      return;
    }
    await this.#start(this.#host.night?.(this.#host.now()) === undefined ? "quiet" : "night");
  }

  /** Whether the hourly upkeep owns the quiet pass: it needs the nightly mode. */
  #hourly(): boolean {
    return this.#host.hourlyUpkeep?.() === true && this.#host.night?.(this.#host.now()) !== undefined;
  }

  /** Whether at least one message of the person's waits past the checkpoint, for the hourly upkeep's trigger. False while the keys are not held. */
  async hasUnswept(): Promise<boolean> {
    if (!this.#hourly() || !this.#host.ready() || !this.#has()) {
      return false;
    }
    try {
      const loaded = await this.#look();
      return loaded !== undefined && toSweep(loaded.messages, loaded.checkpoint).some((message) => message.from === "person");
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return false;
      }
      throw error;
    }
  }

  /**
   * The hourly upkeep's catch-up: the quiet pass's one bounded sweep over the messages past the checkpoint, started by the upkeep and by nothing else, with the
   * same checkpoint as the night. Says how it ended; "idle" where it did not start (the hourly upkeep is off, or nothing waits).
   */
  async catchUp(): Promise<SweepEnded> {
    if (!this.#hourly() || !this.#host.ready() || !this.#has()) {
      return "idle";
    }
    this.#lastEnded = "idle";
    await this.#start("quiet");
    return this.#lastEnded;
  }

  /** The last client disconnected, inside the idle tail: unswept messages in any thread are swept now (rule 469). */
  left(): void {
    if (this.#host.night?.(this.#host.now()) === undefined) {
      this.#detach("left");
    }
  }

  /** A client connected and has its sync: messages waiting from before are swept now. */
  connected(): void {
    if (this.#host.night?.(this.#host.now()) === undefined) {
      this.#detach("backlog");
    }
  }

  /** A turn ended: 20 messages waiting are swept now, and a sweep comes due a quiet time later for fewer. */
  turnEnded(): void {
    this.soon();
    if (this.#host.night?.(this.#host.now()) === undefined) {
      this.#detach("batch");
    }
  }

  /**
   * A side thread was erased: its checkpoint goes with it (rule 468). Never fails its caller. The erasure runs inside the order frames are
   * handled in, or outside it when keys come, so this waits for no step of that order: it takes the checkpoint's own lock, which a write holds.
   */
  async erased(thread: string): Promise<void> {
    try {
      await this.#exclusive(async () => {
        const loaded = await this.#checkpoint();
        if (loaded === undefined || !Object.hasOwn(loaded.threads, thread)) {
          return;
        }
        const { [thread]: _gone, ...rest } = loaded.threads;
        await this.#put({ main: loaded.main, threads: rest });
      });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  /** Runs `task` once every task before it that reads and writes the checkpoint has ended. */
  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#lock.then(task, task);
    this.#lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Starts a sweep for `start` apart from the caller, kept alive by the host; nothing when one goes, no turn is idle, or no keys are held. */
  #detach(start: SweepStart): void {
    if (this.#running !== undefined || !this.#host.ready() || !this.#has()) {
      return;
    }
    const work = this.#start(start);
    this.#host.keepAlive?.(work);
  }

  /** The chain of sweeps for `start`, one at a time. */
  #start(start: SweepStart): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    const running = this.#chain(start).finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  async #chain(start: SweepStart): Promise<void> {
    let ended: SweepEnded = "idle";
    try {
      ended = await this.#sweeps(start);
    } catch (error) {
      this.#log("memory.sweep", { start, outcome: "thrown" });
      this.#host.failed(error);
      ended = "failed";
    }
    this.#lastEnded = ended;
    this.#settle(ended, start);
    if (start === "night" && ended === "done") {
      await this.#resume();
    }
  }

  /** A night that read its chain's worth and left messages waiting carries on a quiet time later, where the next night would leave them a day. */
  async #resume(): Promise<void> {
    try {
      if (await this.#waiting()) {
        this.#host.storage.kv.put(DUE_KEY, this.#host.now() + SWEEP_QUIET_MS);
        this.wake();
      }
    } catch (error) {
      this.#host.failed(error);
    }
  }

  /** The sweeps of a chain: while `done` and messages wait, the next, at most `CHAIN_MAX`. */
  async #sweeps(start: SweepStart): Promise<SweepEnded> {
    let ended: SweepEnded = "idle";
    for (let each = 0; each < CHAIN_MAX; each++) {
      const first = each === 0;
      // A night that finds a turn working comes again a quiet time later, where another start would wait for the next message to ask.
      if (first && start === "night" && this.#host.turning()) {
        return "busy";
      }
      if (first && !(await this.#startsNow(start))) {
        return "idle";
      }
      ended = await this.#once(start);
      // The next sweep of a chain waits for the next alarm once the pass has spent its budget: the first is always taken, the rest while it has room.
      if (ended === "done" && this.#host.budget?.().over() === true && (await this.#waiting())) {
        return "aborted";
      }
      // A quiet pass in the nightly mode is one sweep: what is left waits for the next pass or the night.
      if (this.#bounded(start) || ended !== "done" || !(await this.#waiting())) {
        return ended;
      }
    }
    return ended;
  }

  /** Whether `start` is a quiet pass in the nightly mode: one sweep of a thread with enough messages, never a chain. */
  #bounded(start: SweepStart): boolean {
    return start === "quiet" && this.#host.night?.(this.#host.now()) !== undefined;
  }

  /** What is due next, or the end of the due time, from how the chain ended. */
  #settle(ended: SweepEnded, start: SweepStart): void {
    const { kv } = this.#host.storage;
    const now = this.#host.now();
    if (this.#bounded(start)) {
      this.#settleQuiet(ended);
      return;
    }
    switch (ended) {
      case "done":
      case "idle":
      case "off":
      case "gone":
        // Done with what was waiting; a message that came meanwhile has set a due time of its own, later than now.
        if ((this.#due() ?? 0) <= now) {
          kv.delete(DUE_KEY);
        }
        return;
      case "aborted":
      case "busy":
      case "moved":
      case "unavailable":
        kv.put(DUE_KEY, now + SWEEP_QUIET_MS);
        this.wake();
        return;
      case "spent":
        // The account's day is used up: no alarm is armed for it, and the first start of the next day carries on from the checkpoint.
        kv.put(DUE_KEY, nextDay(now));
        return;
      case "failed":
        kv.put(DUE_KEY, this.#failures() >= FAILS_BEFORE_DAY ? nextDay(now) : now + SWEEP_QUIET_MS);
        this.wake();
        return;
      case "locked":
      case "nomodel":
        // Due still: the session that brings keys wakes it.
        return;
    }
  }

  /**
   * A quiet pass in the nightly mode ends only its own due time, never the night's: a pass that was cut off or found the object busy tries again a quiet time
   * later, one that failed or was held for the day is left to the night, and one that has no keys or model waits for the session that brings them.
   */
  #settleQuiet(ended: SweepEnded): void {
    if (this.#hourly()) {
      // The upkeep keeps its own due time and tries again at its own hour.
      return;
    }
    const { kv } = this.#host.storage;
    switch (ended) {
      case "aborted":
      case "busy":
      case "moved":
      case "unavailable":
        kv.put(QUIET_DUE_KEY, this.#host.now() + SWEEP_QUIET_MS);
        this.wake();
        return;
      case "locked":
      case "nomodel":
        return;
      default:
        if ((this.#quietDue() ?? 0) <= this.#host.now()) {
          kv.delete(QUIET_DUE_KEY);
        }
    }
  }

  /**
   * The one place a quiet pass in the nightly mode is decided: lab only, and a thread with enough of the person's words. It is no count a day: a pass is
   * due only a quiet time after a message of theirs (`soon`) and ends its due time whatever it found, so with nothing new said none starts.
   */
  #quietStarts(sweepable: readonly SweepMessage[]): boolean {
    const hourly = this.#hourly();
    return (
      this.#host.quietPass?.() === true &&
      hasThreadOf(hourly ? sweepable.filter((message) => message.from === "person") : sweepable, hourly ? 1 : QUIET_MIN_MESSAGES)
    );
  }

  /** Whether `start` holds now: no turn, and the messages waiting are enough for it (`sweepDue`). */
  async #startsNow(start: SweepStart): Promise<boolean> {
    if (this.#host.turning() || !this.#host.ready()) {
      return false;
    }
    let loaded: Loaded | undefined;
    try {
      loaded = await this.#look();
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return false;
      }
      throw error;
    }
    if (loaded === undefined) {
      return false;
    }
    const sweepable = toSweep(loaded.messages, loaded.checkpoint);
    const waiting = sweepable.length;
    if (this.#bounded(start)) {
      return this.#quietStarts(sweepable);
    }
    if (start === "night") {
      // The night reads whatever the person said since the last one, however little: a night with nothing waiting makes no call.
      return waiting > 0;
    }
    const due = sweepDue({
      quietMs: start === "quiet" ? SWEEP_QUIET_MS : this.#quietFor(),
      unswept: waiting,
      lastClientLeft: start === "left",
      clientConnectedWithBacklog: start === "backlog",
      turnRunning: this.#host.turning(),
    });
    // A start by 20 waiting is the only one that needs the count; the others hold with one.
    return due !== undefined && (start !== "batch" || waiting >= SWEEP_BATCH_AT);
  }

  /** Whether messages wait for another sweep of the chain. */
  async #waiting(): Promise<boolean> {
    try {
      const loaded = await this.#look();
      return loaded !== undefined && toSweep(loaded.messages, loaded.checkpoint).length > 0;
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return false;
      }
      throw error;
    }
  }

  /** The checkpoint and the newest messages after its lowest member, or undefined while nothing newer than a look that found none. */
  async #look(): Promise<Loaded | undefined> {
    const latest = await this.#host.transcript.latestSeq();
    const checkpoint = await this.#checkpoint();
    const kept = JSON.stringify(checkpoint);
    if (this.#clean?.latest === latest && this.#clean.checkpoint === kept) {
      return undefined;
    }
    const loaded = await this.#load(checkpoint ?? EMPTY_CHECKPOINT, latest);
    if (toSweep(loaded.messages, loaded.checkpoint).length === 0) {
      if (!loaded.held) {
        this.#clean = { latest, checkpoint: kept };
      }
      return undefined;
    }
    return loaded;
  }

  /**
   * The messages a sweep may read: of the newest `LOOK_MESSAGES` after the lowest checkpoint of any thread, those of a thread with a message of
   * the person's past its own checkpoint, from the one before it (`sweepReads`). Which those are is told by what the transcript keeps in the
   * clear, so only they are opened: one idle side thread's old checkpoint no longer has every message since opened at each turn's end.
   */
  async #load(checkpoint: Checkpoint, latest: number): Promise<Loaded> {
    const floor = Math.min(checkpoint.main, ...Object.values(checkpoint.threads));
    const { transcript } = this.#host;
    const heads = await transcript.heads(floor, LOOK_MESSAGES);
    const reads = sweepReads(heads, checkpoint);
    const first = reads.length === 0 ? [] : await transcript.bySeqs(reads);
    // Quick replies are left out when read, so a thread that opens on them has lost the reply they follow, which is the context of the person's words: that
    // one message more is read, and only then.
    const lead = [...new Map([...first].reverse().map((message) => [message.thread, message])).values()].filter(
      (message) => message.from === "sylo" && isChipsText(message.text),
    );
    const before = lead.flatMap((message) => {
      const at = heads.findIndex((head) => head.seq === message.seq);
      const reply = heads
        .slice(0, Math.max(0, at))
        .reverse()
        .find((head) => head.thread === message.thread && (head.from === "sylo" ? head.run !== true : head.card !== true));
      return reply === undefined ? [] : [reply.seq];
    });
    const read = before.length === 0 ? first : [...(await transcript.bySeqs(before)), ...first].sort((a, b) => a.seq - b.seq);
    // a message that waits for its turn is read by no sweep until the turn has run: it may be the one that opens a sheet (rule 824)
    const waiting = (await this.#host.waiting?.()) ?? [];
    return { checkpoint, messages: this.#readable(read, waiting, await this.#unsaid()), latest, held: waiting.length > 0 };
  }

  /**
   * The one path from transcript messages to the messages a sweep reads, for the batch and for the conversation around it: the person's own words
   * and your Sylo's context replies, one kept for a Vault entry marked so, and a message still waiting for its turn (`waiting`) left out, and so is one a note
   * they removed was said in, or a reply to one (`unsaid`), and one that asks not to be kept, with the replies to it (`keepableMessages`).
   */
  #readable(committed: readonly Committed[], waiting: readonly number[], unsaid: Unsaid): SweepMessage[] {
    const bound = new Set(this.#vaultBound());
    const from = waiting.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...waiting);
    const messages = committed
      .map(sweepMessage)
      .filter((message): message is SweepMessage => message !== undefined && message.seq < from && !unsaid.has(message.seq));
    // What they asked not to keep, and the replies to it, are never read for a note (`keepableMessages`).
    return keepableMessages(messages)
      .filter((message) => !(message.from === "sylo" && this.#host.sensitiveReply?.(message.seq) === true))
      .map((message): SweepMessage => (message.from === "person" && bound.has(message.seq) ? { ...message, kind: "vault" } : message));
  }

  /** The messages the notes the person removed were said in, none where the host keeps none. */
  async #unsaid(): Promise<Unsaid> {
    return (await this.#host.unsaid?.()) ?? new Unsaid(new Map());
  }

  /** The checkpoint as storage holds it: none kept is the empty one; one that isn't of its shape starts again from none (counted in the log). */
  async #checkpoint(): Promise<Checkpoint | undefined> {
    const bytes = await this.#host.checkpoints.get(CHECKPOINT_KEY);
    if (bytes === undefined) {
      return EMPTY_CHECKPOINT;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      parsed = undefined;
    }
    const read = readCheckpoint(parsed);
    if (read === undefined) {
      this.#log("memory.sweep", { outcome: "checkpoint_unreadable" });
    }
    return read ?? EMPTY_CHECKPOINT;
  }

  async #put(checkpoint: Checkpoint): Promise<void> {
    await this.#host.checkpoints.put(CHECKPOINT_KEY, new TextEncoder().encode(JSON.stringify(checkpoint)));
    this.#clean = undefined;
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // One sweep

  async #once(start: SweepStart): Promise<SweepEnded> {
    this.#minThread = this.#bounded(start) && !this.#hourly() ? QUIET_MIN_MESSAGES : 0;
    try {
      return await this.#onceOf(start);
    } finally {
      this.#minThread = 0;
      // A batch that threw after its write leaves no told count for the next to log or nudge by.
      this.#toldKept = 0;
    }
  }

  async #onceOf(start: SweepStart): Promise<SweepEnded> {
    const started = this.#host.now();
    const counts = { calls: 0, costUsd: 0, inTokens: 0 };
    const wrote = emptyWrote();
    let messages = 0;
    this.#spent = false;
    const ended = await this.#sweep(counts, wrote, (read) => {
      messages = read;
    });
    this.#log("memory.sweep", {
      start,
      outcome: ended,
      messages,
      calls: counts.calls,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      in_tokens_est: counts.inTokens,
      added: wrote.added,
      reinforced: wrote.reinforced,
      updated: wrote.updated,
      superseded: wrote.superseded,
      corroborated: wrote.corroborated,
      promoted: wrote.promoted,
      judged: wrote.judged,
      refused_guess: wrote.refusedGuess,
      details: wrote.details,
      details_failed: wrote.detailsFailed,
      details_held: wrote.detailsHeld,
      dropped_removed: wrote.removed,
      none: wrote.none,
      malformed: wrote.malformed,
      repaired: wrote.repaired,
      salvaged: wrote.salvaged,
      cut: wrote.cut,
      lost: wrote.lost,
      untyped: wrote.untyped,
      stale: wrote.stale,
      refused: wrote.refused,
      full: wrote.full,
      ...Object.fromEntries(Object.entries(wrote.dropped).map(([reason, count]) => [`dropped_${reason}`, count])),
      told: this.#toldKept,
      duration_ms: this.#host.now() - started,
    });
    // Told notes too: what was written is taken into the index (and the pages' and brief's passes asked) a quiet moment from now.
    if (ended === "done" && wrote.added + wrote.reinforced + wrote.updated + wrote.superseded + wrote.corroborated + this.#toldKept > 0) {
      this.#host.wrote?.();
    }
    return ended;
  }

  async #sweep(counts: { calls: number; costUsd: number; inTokens: number }, wrote: Wrote, read: (messages: number) => void): Promise<SweepEnded> {
    const model = this.#host.model();
    if (model === undefined) {
      return "nomodel";
    }
    if (!this.#host.ready()) {
      return "locked";
    }
    // Other work due now (a run keeps its alarms due while it works) gives the same answer, before any message is read for a call that would be cut off.
    if (this.#host.turning() || this.#host.yielding?.() === true) {
      return "busy";
    }
    let prepared: Prepared | SweepEnded;
    try {
      prepared = await this.#preparedWithNear();
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "locked";
      }
      throw error;
    }
    if (typeof prepared === "string") {
      return prepared;
    }
    read(prepared.request.included.length);
    const asked = await this.#ask(model, prepared, counts);
    if (typeof asked === "string") {
      return asked;
    }
    const answered = await this.#judge(model, prepared, asked, counts, wrote);
    if (typeof answered === "string") {
      return answered;
    }
    const told = await this.#told(model, prepared, counts);
    if (told === "aborted") {
      return "aborted";
    }
    try {
      // The days are asked for before the step, so nothing the step holds is waited on for them.
      const days = await this.#daysOf(prepared.request.included);
      const ended = await this.#host.step(prepared.thread, (notes) => this.#exclusive(() => this.#write(notes, prepared, answered, wrote, days, told)));
      this.#clearHolds(ended, answered);
      return ended;
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "locked";
      }
      throw error;
    }
  }

  /**
   * Lab: what your Sylo told the person in its replies to the batch, read by one more call (`told-pass.ts`), with the replies of them that are outside: a reply is
   * outside unless the record says plainly that the turn that wrote it had nothing from outside in view (one the record lost is outside). The batch's own reading
   * stands whatever this answers; "aborted" when the call was cut off.
   */
  async #told(
    model: LabelModel,
    prepared: Prepared,
    counts: { calls: number; costUsd: number; inTokens: number },
  ): Promise<{ readonly items: readonly ToldItem[]; readonly outside: ReadonlySet<number> } | "aborted"> {
    if (prepared.replies.length === 0) {
      return { items: [], outside: new Set() };
    }
    const items = await askTold(
      this.#caller(model, counts),
      () => this.#mayCall(),
      prepared.replies.map((reply) => ({ n: reply.seq, reply: reply.text, before: reply.before.text })),
    );
    if (items === "aborted") {
      return "aborted";
    }
    const seqs = items.map((item) => item.n);
    const outside = seqs.length === 0 ? new Set<number>() : ((await this.#host.outsideReplies?.(prepared.thread, seqs)) ?? new Set(seqs));
    return { items, outside };
  }

  // The batch prepared; and, when what it means finds facts it may change in other words, prepared again with them. That is asked outside the order frames
  // are handled in.
  async #preparedWithNear(): Promise<Prepared | SweepEnded> {
    const prepared = await this.#host.serialize(() => this.#prepare());
    if (typeof prepared === "string") {
      return prepared;
    }
    const near = await this.#near(prepared.request.included);
    return near.length > 0 ? this.#host.serialize(() => this.#prepare(near)) : prepared;
  }

  /**
   * The facts nearest the first few messages of a batch by meaning, one question for each so a long batch of many things is not blurred into one, taken in
   * turn so each message has its share: `nearOf` holds the limits.
   */
  async #near(messages: readonly SweepMessage[]): Promise<readonly number[]> {
    return nearOf(this.#host.relatedFactIds, messages);
  }

  /** The day each of `messages` was written, in the person's own days, by seq; none for a message with no time or when no zone is asked. */
  async #daysOf(messages: readonly SweepMessage[]): Promise<ReadonlyMap<number, string>> {
    const days = new Map<number, string>();
    for (const message of messages) {
      const day = message.at === undefined ? undefined : await this.#host.dayOf?.(message.at);
      if (day !== undefined) {
        days.set(message.seq, day);
      }
    }
    return days;
  }

  /**
   * In one step: the setting and the checkpoint read, the messages looked at, the thread of the oldest waiting chosen and its request made.
   * With remember off, the checkpoint moves past everything waiting without a call (rule 474).
   */
  async #prepare(near?: readonly number[]): Promise<Prepared | SweepEnded> {
    const marker = this.#host.marker();
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return "unavailable";
    }
    const checkpoint = (await this.#checkpoint()) ?? EMPTY_CHECKPOINT;
    const loaded = await this.#load(checkpoint, await this.#host.transcript.latestSeq());
    if (keeping.state === "set" && !keeping.keeping.remember) {
      const waiting = unswept(loaded.messages, checkpoint);
      if (waiting.length > 0) {
        await this.#put(advanced(checkpoint, waiting));
      }
      return "off";
    }
    const sweepable = toSweep(loaded.messages, checkpoint);
    const first = this.#minThread > 1 ? sweepable.find((message) => threadCount(sweepable, message.thread) >= this.#minThread) : sweepable[0];
    if (first === undefined) {
      return "idle";
    }
    const thread = first.thread;
    const inThread = sweepable.filter((message) => message.thread === thread);
    // The day each message was written is told to the call (for a plan "on Thursday"): made for the few the request will hold.
    const whole = this.#wholeDay();
    const told = await this.#daysOf(inThread.slice(0, whole ? SWEEP_DAY_MESSAGES : SWEEP_MAX_MESSAGES));
    const batch = inThread.map((message): SweepMessage => {
      const day = told.get(message.seq);
      return day === undefined ? message : { ...message, day };
    });
    const everything = unswept(loaded.messages, checkpoint).filter((message) => message.thread === thread);
    const view = await this.#notes();
    const memory = memoryOf(view.notes, (this.#host.today ?? this.#host.now)());
    const replies = repliesTo(loaded.messages, batch);
    const request = sweepRequest(
      batch,
      replies,
      near === undefined ? memory.memory : { ...memory.memory, near },
      this.#host.personName(),
      this.#batchLimit(thread, first.seq),
      whole,
      true,
      true,
      true,
    );
    const taken = request.included.length;
    const through = taken === batch.length ? (everything.at(-1)?.seq ?? first.seq) : (batch[taken]?.seq ?? first.seq + 1) - 1;
    const toldSources = toldSourcesOf(
      loaded.messages.filter((message) => message.thread === thread),
      request.included,
    );
    return {
      marker,
      thread,
      checkpoint,
      through,
      first: first.seq,
      request,
      skipped: everything.length - taken,
      versions: new Map(view.notes.map((note) => [note.id, note.version])),
      replies: toldSources,
    };
  }

  /**
   * One call of the background model, outside any step: cut off the moment a turn starts or other work is due, its cost kept at once. The text it
   * answered, if it did, and whether it was cut off. A call that throws answers nothing and is reported for the error tracker.
   */
  async #call(
    model: LabelModel,
    request: { readonly system: string; readonly user: string; readonly maxTokens: number; readonly schema?: ResponseSchema },
    counts: { calls: number; costUsd: number; inTokens: number },
  ): Promise<StepCall> {
    // A call that would be cut off at once is not made: it would be booked at an estimate of its input, many times what it really costs, and a
    // person's run, which keeps its own alarms due while it works, would spend the account's day on calls that never answered.
    if (this.#host.turning() || this.#host.yielding?.() === true) {
      return { text: undefined, cut: undefined, aborted: true, provider: undefined };
    }
    const controller = new AbortController();
    this.#controller = controller;
    // A turn that starts (`interrupt`) cuts the call at once; a turn that is waiting, or work due now, is found by looking every `WATCH_MS`.
    const watch = setInterval(() => {
      if (this.#host.turning() || this.#host.yielding?.() === true) {
        controller.abort();
      }
    }, WATCH_MS);
    const tokens = estimateTokens(request.system) + estimateTokens(request.user);
    let text: string | undefined;
    let cut: string | undefined;
    let cost = 0;
    let answered = false;
    let refused = false;
    let provider: string | undefined;
    // Requests the call took: the reading model retries a failed try, and the log counts each.
    let requests = 1;
    try {
      const answer = await untilAborted(
        model({
          system: request.system,
          user: request.user,
          maxTokens: request.maxTokens,
          signal: controller.signal,
          ...(request.schema === undefined ? {} : { schema: request.schema }),
        }),
        controller.signal,
      );
      cost = Number.isFinite(answer.costUsd) && answer.costUsd > 0 ? answer.costUsd : 0;
      text = answer.text;
      refused = daySpent(answer);
      // A reply that reached its token limit answers no `text`, only what it had written so far.
      cut = partialOf(answer);
      requests = answer.calls !== undefined && Number.isSafeInteger(answer.calls) && answer.calls > 1 ? answer.calls : 1;
      provider = answer.provider;
      answered = true;
    } catch (error) {
      if (!controller.signal.aborted) {
        this.#host.failed(error);
      }
    } finally {
      clearInterval(watch);
      this.#controller = undefined;
      this.#counted(counts, refused, { cost, billed: !answered || controller.signal.aborted, requests, tokens });
    }
    return { text, cut, aborted: controller.signal.aborted || this.#host.turning(), provider };
  }

  /**
   * A call as the log counts it; the account's guard books what it cost. One cut off or failed (`billed`) is billed for its input whatever it reports, so it
   * is counted at an estimate from the tokens it carried. One the guard sent nothing for, as its day is used up, is no call, and none more is asked.
   */
  #counted(
    counts: { calls: number; costUsd: number; inTokens: number },
    refused: boolean,
    call: { readonly cost: number; readonly billed: boolean; readonly requests: number; readonly tokens: number },
  ): void {
    if (refused) {
      this.#spent = true;
      return;
    }
    counts.costUsd += call.billed ? Math.max(call.cost, estimatedInputUsd(call.tokens)) : call.cost;
    counts.calls += call.requests;
    counts.inTokens += call.tokens;
  }

  /** The sweep's call as the write step makes it: one request of the background model, on the account's guard (`#call`). */
  #caller(model: LabelModel, counts: { calls: number; costUsd: number; inTokens: number }): StepCaller {
    return (request) => this.#call(model, request, counts);
  }

  /** Whether one more call is asked: none once the account's guard refused one of this sweep for the day (`#spent`). */
  #mayCall(): boolean {
    return !this.#spent;
  }

  /**
   * The sweep's call: its answer, or why there is none. An answer that does not read is asked for once more (`askBatch`, the one retry rule), so a batch
   * is no longer thrown back for a later pass over one bad answer. A call that failed outright, or was cut by a turn, is not asked again.
   */
  async #ask(model: LabelModel, prepared: Prepared, counts: { calls: number; costUsd: number; inTokens: number }): Promise<SweepAnswer | SweepEnded> {
    const asked = await askBatch(this.#caller(model, counts), () => this.#mayCall(), prepared.request, this.#log);
    if (asked === "failed" && this.#spent) {
      return "spent";
    }
    return asked === "failed" ? this.#failed(prepared) : asked;
  }

  /** The second look at the guesses the answer holds (`judgeGuesses`). */
  async #judge(
    model: LabelModel,
    prepared: Prepared,
    answer: SweepAnswer,
    counts: { calls: number; costUsd: number; inTokens: number },
    wrote: Wrote,
  ): Promise<SweepAnswer | SweepEnded> {
    return judgeGuesses(this.#caller(model, counts), () => this.#mayCall(), prepared, answer, wrote);
  }

  /** A call or answer that failed: the checkpoint holds, and the same batch failing again and again waits for the next day. */
  #failed(prepared: Prepared): SweepEnded {
    const key = `${prepared.thread ?? ""}\u0000${prepared.through}`;
    const held: unknown = this.#host.storage.kv.get(FAILS_KEY);
    const before = typeof held === "object" && held !== null && (held as { key?: unknown }).key === key ? Number((held as { count?: unknown }).count) : 0;
    this.#host.storage.kv.put(FAILS_KEY, { key, count: (Number.isFinite(before) ? before : 0) + 1 });
    return "failed";
  }

  /** A sweep that ended: the failures in a row are forgotten, and so is a cut batch once an answer to it was not cut. */
  #clearHolds(ended: SweepEnded, answer: SweepAnswer): void {
    if (ended !== "done") {
      return;
    }
    this.#host.storage.kv.delete(FAILS_KEY);
    if (answer.cut !== true) {
      this.#host.storage.kv.delete(CUTS_KEY);
    }
  }

  /** How many messages the batch that starts at `first` may hold: all of a request's, or the half that is left of a batch whose answer was cut off. */
  #batchLimit(thread: string | undefined, first: number): number {
    const most = this.#wholeDay() ? SWEEP_DAY_MESSAGES : SWEEP_MAX_MESSAGES;
    const held: unknown = this.#host.storage.kv.get(CUTS_KEY);
    const same = typeof held === "object" && held !== null && (held as { key?: unknown }).key === `${thread ?? ""}\u0000${first}`;
    const limit = same ? Number((held as { limit?: unknown }).limit) : most;
    return Number.isSafeInteger(limit) && limit >= 1 ? Math.min(limit, most) : most;
  }

  /** Whether a thread's whole day is read in one call: the nightly mode. */
  #wholeDay(): boolean {
    return this.#host.night?.(this.#host.now()) !== undefined;
  }

  /** The checkpoint moved past what the answer covered: all of the batch, or for an answer that broke off, the messages before its last whole op. */
  async #moveCheckpoint(checkpoint: Checkpoint, prepared: Prepared, answer: SweepAnswer, wrote: Wrote): Promise<void> {
    const through = answer.cut === true ? this.#coveredBy(prepared, answer, wrote) : prepared.through;
    if (through !== undefined) {
      await this.#put(advanced(checkpoint, [prepared.thread === undefined ? { seq: through } : { seq: through, thread: prepared.thread }]));
    }
  }

  /**
   * Where the checkpoint may move to after an answer that broke off: before the message of its last whole op, since the ops after it are lost and
   * that message's own may be only partly there. When no message is covered, the next try takes half the batch (`CUTS_KEY`), until a batch of one
   * is all that is left; that one is let go (counted in `wrote.lost`), because asking again gives the same answer. Undefined: do not move.
   */
  #coveredBy(prepared: Prepared, answer: SweepAnswer, wrote: Wrote): number | undefined {
    const seqs = new Set(prepared.request.included.map((message) => message.seq));
    const last = answer.ops.findLast((op) => op.op !== "none" && seqs.has(op.seq));
    const lastSeq = last === undefined || last.op === "none" ? undefined : last.seq;
    if (lastSeq !== undefined && prepared.request.included.some((message) => message.seq < lastSeq)) {
      this.#host.storage.kv.delete(CUTS_KEY);
      return lastSeq - 1;
    }
    const held = prepared.request.included.length;
    if (held <= 1) {
      this.#host.storage.kv.delete(CUTS_KEY);
      wrote.lost = held;
      return prepared.through;
    }
    this.#host.storage.kv.put(CUTS_KEY, { key: `${prepared.thread ?? ""}\u0000${prepared.first}`, limit: Math.floor(held / 2) });
    return undefined;
  }

  #failures(): number {
    const held: unknown = this.#host.storage.kv.get(FAILS_KEY);
    const count = typeof held === "object" && held !== null ? Number((held as { count?: unknown }).count) : 0;
    return Number.isFinite(count) ? count : 0;
  }

  /**
   * The results written and the checkpoint moved, in the one step. Everything is read again here: the store may have changed under the call
   * (another marker, a thread erased, a fact the person edited, the setting turned off). Facts are written before the checkpoint moves, so a
   * sweep cut short reads the same messages again, and a fact it wrote already is then only said again, never added twice.
   */
  async #write(
    notes: SweepNotes & { readonly addTold: NoteStore["add"] },
    prepared: Prepared,
    answer: SweepAnswer,
    wrote: Wrote,
    days: ReadonlyMap<number, string>,
    told: { readonly items: readonly ToldItem[]; readonly outside: ReadonlySet<number> } = { items: [], outside: new Set() },
  ): Promise<SweepEnded> {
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
      return "off";
    }
    const checkpoint = (await this.#checkpoint()) ?? EMPTY_CHECKPOINT;
    if (JSON.stringify(checkpoint) !== JSON.stringify(prepared.checkpoint)) {
      return "moved";
    }
    const loaded = await this.#load(checkpoint, await this.#host.transcript.latestSeq());
    const present = new Map(loaded.messages.map((message) => [message.seq, message]));
    // The messages as they are now: one erased since (its thread went) is not read, and nothing is written from the others either.
    const included = prepared.request.included.filter((message) => present.get(message.seq)?.text === message.text);
    if (included.length !== prepared.request.included.length) {
      return "gone";
    }
    // The thread around the batch (before its first message and after its last), read now so an erasure since the call is seen, grounds a subject the
    // batch does not write; it is no fact's source.
    const first = included[0]?.seq ?? prepared.first;
    const last = included.at(-1)?.seq ?? first;
    const [earlier, later] = await Promise.all([
      this.#host.transcript.around(first, prepared.thread, SWEEP_SCOPE_BEFORE, 0),
      this.#host.transcript.around(last, prepared.thread, 0, SWEEP_SCOPE_AFTER),
    ]);
    const around = [...new Map([...earlier.messages, ...later.messages].map((message) => [message.seq, message])).values()];
    const conversation = this.#readable(around, (await this.#host.waiting?.()) ?? [], await this.#unsaid());
    const view = await this.#notes();
    await writeAnswer(
      {
        notes,
        host: this.#host,
        batch: prepared,
        included,
        conversation,
        view: view.notes,
        leaveOut: keeping.state === "set" ? keeping.keeping.leaveOut : [],
        policy: sweepPolicy(prepared, included, days),
        wrote,
      },
      answer,
    );
    // Told notes in the same step, from replies still as they were read (one erased or changed since is not written from), dated by the message each answers.
    const replies = new Map(prepared.replies.map((reply) => [reply.seq, reply]));
    const standing = told.items.filter((item) => present.get(item.n)?.text === replies.get(item.n)?.text);
    if (standing.length > 0) {
      const kept = await this.#host.notes.list({ limit: MAX_NOTES, withTold: true });
      this.#toldKept = await writeTold(
        notes,
        kept,
        standing,
        (seq) => {
          const reply = replies.get(seq);
          if (reply === undefined) {
            return undefined;
          }
          const day = days.get(reply.before.seq);
          return {
            sourceOrigin: { kind: "message", ...(prepared.thread === undefined ? {} : { thread: prepared.thread }), seq },
            outside: told.outside.has(seq),
            ...(day === undefined ? {} : { day }),
          };
        },
        { by: "sylo", now: this.#host.now(), leaveOut: keeping.state === "set" ? keeping.keeping.leaveOut : [] },
      );
    }
    await this.#moveCheckpoint(checkpoint, prepared, answer, wrote);
    return "done";
  }

  /** The notes as the request is made from them, cached while the store's stamp holds. */
  async #notes(): Promise<View> {
    const stamp = this.#host.stamp();
    if (this.#view?.stamp === stamp) {
      return this.#view;
    }
    const notes = await this.#host.notes.list({ limit: MAX_NOTES });
    this.#view = { stamp, notes };
    return this.#view;
  }

  #quietDue(): number | undefined {
    if (this.#hourly()) {
      return undefined;
    }
    const held: unknown = this.#host.storage.kv.get(QUIET_DUE_KEY);
    return typeof held === "number" && Number.isFinite(held) ? held : undefined;
  }

  #due(): number | undefined {
    const held: unknown = this.#host.storage.kv.get(DUE_KEY);
    return typeof held === "number" && Number.isFinite(held) ? held : undefined;
  }

  /** How long it has been since the person's last message or turn's end; as long as a quiet time when none is kept. */
  #quietFor(): number {
    const activity = this.#activity();
    return activity === undefined ? SWEEP_QUIET_MS : this.#host.now() - activity;
  }

  #activity(): number | undefined {
    const held: unknown = this.#host.storage.kv.get(ACTIVITY_KEY);
    return typeof held === "number" && Number.isFinite(held) ? held : undefined;
  }
}

function threadCount(messages: readonly SweepMessage[], thread: string | undefined): number {
  return messages.filter((message) => message.thread === thread).length;
}

/** Whether some thread holds at least `least` of `messages`. */
function hasThreadOf(messages: readonly SweepMessage[], least: number): boolean {
  return messages.some((message) => threadCount(messages, message.thread) >= least);
}

/** The write policy of the person's own chat: facts quoted from messages they typed, written as your Sylo's, dated by the day each message was written. */
function sweepPolicy(prepared: Prepared, included: readonly SweepMessage[], days: ReadonlyMap<number, string>): WritePolicy {
  return {
    by: "sylo",
    outside: false,
    said: true,
    counts: false,
    keepsDetails: true,
    // The message a fact rests on, dated by when it was sent (rule 359): the sweep read it, so it knows.
    originOf: (seq) => {
      const sent = included.find((message) => message.seq === seq)?.at;
      return { kind: "message", ...(prepared.thread === undefined ? {} : { thread: prepared.thread }), seq, ...(sent === undefined ? {} : { sent }) };
    },
    dayOf: (seq) => days.get(seq),
    // Only while it is as the request showed it: the person's edit meanwhile is never written over, nor a fact they wrote.
    targetable: (note, shown) => !(note.faded === true || note.by === "you" || note.importanceBy === "you" || (shown !== undefined && note.version !== shown)),
    alreadyCites: (note, source) => note.sources?.some((ref) => ref.source === source) === true,
  };
}

/** The start of the day after `now`'s, UTC, which is when the account's day rolls. */
function nextDay(now: number): number {
  return Date.parse(`${dayKey(now)}T00:00:00Z`) + DAY_MS;
}

/**
 * A transcript message as the sweep reads it: the person's own, and your Sylo's replies of the conversation as context. Left out altogether: a
 * reply of a run (a routine's or a proactive run's words are never read, not even as context), and everything of the person's that is not their own
 * words (`theirWords`): a card's answer and a tap on a quick reply are the choice of a label some message of your Sylo's wrote, which a page or a mail may have steered,
 * so what it says is not something the person said. A paste is read by the import's own reading, as a message of kind `import`.
 */
function sweepMessage(message: Committed): SweepMessage | undefined {
  if (message.from === "sylo") {
    // Quick replies are for the screen, never read as the Sylo's words.
    return message.runId === undefined && !isChipsText(message.text)
      ? { seq: message.seq, from: "sylo", text: message.text, ...(message.thread === undefined ? {} : { thread: message.thread }) }
      : undefined;
  }
  // A paste is the server's own fixed line (`importLine`); everything else of the person's is theirs only when typed or dictated (`theirWords`).
  const paste = importLine(message);
  const words = paste ?? theirWords(message);
  if (words === undefined) {
    return undefined;
  }
  return {
    seq: message.seq,
    from: "person",
    text: words,
    at: message.at,
    ...(message.thread === undefined ? {} : { thread: message.thread }),
    // The message an import is shown as: its words are the server's, and the paste is read by the import's own reading, never by this.
    ...(paste !== undefined ? { kind: "import" } : {}),
  };
}

export { knownOf };
