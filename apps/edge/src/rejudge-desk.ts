// The one-time re-judge of old automatic sensitive marks (client protocol, rule 371). Before the model judged what is sensitive, a wide word
// list marked a fact the moment it was kept, and a mark nobody chose keeps "Wants to learn Christian Dior history" out of the feed, the pages and
// the ideas. This desk looks at each such mark once, asks the background model whether the fact is sensitive, and lets the mark go only when the
// model is sure it is not (`@sylo/loop/rejudge` holds the rules: which marks, the question, the reading of the answer, the score).
//
// - Once per note. The first time the desk runs it keeps the newest note id (`upto`); it then goes through the notes up to that id in order and
//   keeps how far it got (`next`). Every note it passes has been looked at, whatever came of it, so the pass is done when it reaches `upto` and is
//   never made again; a note kept after it started is never looked at. Nothing is written until a batch is answered.
// - Only a mark nobody chose (`rejudgeable`): the person's own mark, a command's, a note the person wrote, a note kept or reworded since the model
//   began to judge, a mark that the topic or value alone explains, a secret the backstop reads and a health key are never looked at, so those words
//   are not even sent. A fact under a topic the person leaves out is not sent either. Only the words of a fact go to the model, in one fenced
//   block with the number to answer by, never its topic, subjects, value or sources.
// - The model can only let a mark go, and only when its answer to "how sure are you that this is not sensitive" is `REJUDGE_RELEASE_AT` or more,
//   and the canary in the batch was kept. An answer that is missing, odd or lower keeps the mark. A release is one edit of the note as your Sylo
//   (`released`), told to every connection as a sweep's change is, and the store refuses it for a mark that was chosen. The pages, the brief and the
//   feed are told that facts came back.
// - In the background: one call a batch of `REJUDGE_BATCH` facts, `REJUDGE_CHAIN_CALLS` a run, the rest `REJUDGE_CHAIN_GAP_MS` later. No day of its own:
//   its model is on the account's guard, which alone bounds it, and a call the guard sends nothing for, as the account's day is used up, ends the run
//   `spent` and the batch waits. It makes none while a turn or a run works, with no keys or no model, or while Remember is off; what is left waits for
//   the next alarm.
// - The journal hears of each fact that came back (its subject and topic and where to open it, never a word of it), up to `REJUDGE_JOURNAL_ROWS`,
//   and at the end of one more entry for how many more there were.
//
// Nothing here keeps or logs a note's words, a score or the model's answer: the log holds counts, codes, durations and spend.
import { estimatedInputUsd } from "@sylo/loop/extract";
import { REJUDGE_BATCH, type RejudgeAsk, readRejudgeAnswer, rejudgeable, rejudgeRequest, releasable } from "@sylo/loop/rejudge";
import { type KeepingRead, MAX_NOTES, type Note, type NoteStore } from "@sylo/loop/store";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { estimateTokens } from "@sylo/protocol/tokens";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import { daySpent, type LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** The most facts the journal names one by one; any more are one count at the end. */
export const REJUDGE_JOURNAL_ROWS = 30;
/** The longest a call is waited for. */
const CALL_MS = 60_000;
/** How long a pass that was held (busy, spent, Remember off, a failed call) waits for its next try. */
export const REJUDGE_RETRY_MS = 30 * 60_000;
/** How many calls in a row may fail on the same batch before it is passed over, its marks left as they are. */
const MAX_FAILED_TRIES = 3;
/** The most calls one run chains before it gives way and goes on at the next alarm: it paces, not caps, so one run never holds the object for long. */
export const REJUDGE_CHAIN_CALLS = 10;
/** How long after a chain the next one starts: it paces, not caps, so chains are spread out rather than one burst; the pass still runs to the end. */
export const REJUDGE_CHAIN_GAP_MS = 45_000;

/** Where the pass is: the newest id it covers, the id it has passed, and what it has released, looked at and kept so far. Numbers alone. */
const STATE_KEY = "rejudge.state";
/** How many calls in a row failed on the batch it is at. */
const FAILS_KEY = "rejudge.fails";

interface State {
  readonly upto: number;
  readonly next: number;
  readonly released: number;
  readonly looked: number;
  readonly done: boolean;
}

interface Counts {
  calls: number;
  costUsd: number;
  looked: number;
  sent: number;
  released: number;
  kept_out: number;
  stale: number;
  unscored: number;
  steered: number;
}

/** The next stretch of notes: what the model is asked about, and how far it reaches. */
interface Batch {
  readonly asks: readonly RejudgeAsk[];
  readonly versions: ReadonlyMap<number, number>;
  readonly through: number;
  readonly passed: number;
  readonly leftOut: number;
}

/** Why a run ended, for the log. */
export type RejudgeEnded = "done" | "chained" | "nomodel" | "locked" | "busy" | "off" | "spent" | "failed" | "unavailable";

export interface RejudgeHost {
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
  /** Facts came back: the pages that name them may want their articles written, the brief and the feed may use them. */
  readonly wrote?: () => void;
  /** Facts came back: the journal's entries for them, one for each of `notes`, and when `more` is more than none one for that many others. */
  readonly journal: (notes: readonly Pick<Note, "id" | "about" | "topic">[], more: number) => void;
  /** Something failed that the person can't see, for the error tracker: what it throws holds nothing of a note. */
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
}

export class RejudgeDesk {
  readonly #host: RejudgeHost;
  readonly #log: Log;
  #running: Promise<void> | undefined;

  constructor(host: RejudgeHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Whether a run is going now. */
  get running(): boolean {
    return this.#running !== undefined;
  }

  /** Whether the pass is over: it ran to the end once, and never runs again. */
  get done(): boolean {
    return this.#state()?.done === true;
  }

  /** Sets the alarm for the pass, once keys are held: at start and once keys come. Nothing when the pass is over or no model is configured. */
  wake(): void {
    if (!this.done && this.#host.ready() && this.#host.model() !== undefined) {
      this.#host.wakeAt(this.#host.now());
    }
  }

  /** The person's setting changed: a pass held because Remember was off goes on once it is on. */
  keepingChanged(): void {
    this.wake();
  }

  /** The keys went: nothing is held here but numbers. */
  forget(): void {}

  /** The alarm fired: the pass goes on. Never fails its caller. */
  async alarm(): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    if (this.done || !this.#host.ready()) {
      return;
    }
    const running = this.#run().finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  async #run(): Promise<void> {
    const started = this.#host.now();
    const counts: Counts = { calls: 0, costUsd: 0, looked: 0, sent: 0, released: 0, kept_out: 0, stale: 0, unscored: 0, steered: 0 };
    let ended: RejudgeEnded;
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
    this.#log("memory.rejudge", {
      outcome: ended,
      calls: counts.calls,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      looked: counts.looked,
      sent: counts.sent,
      released: counts.released,
      kept_out: counts.kept_out,
      stale: counts.stale,
      unscored: counts.unscored,
      steered: counts.steered,
      duration_ms: this.#host.now() - started,
    });
  }

  /** What is due after a run: nothing when the pass is over, a later try when it was held, the next keys when it is locked. */
  #settle(ended: RejudgeEnded): void {
    switch (ended) {
      case "done":
      case "nomodel":
      case "locked":
        return;
      case "off":
        // Remember is off: nothing is due until the person turns it on (`keepingChanged`).
        return;
      case "chained":
        // A chain's worth was made: the pass goes on a short gap later, after whatever else is due.
        this.#host.wakeAt(this.#host.now() + REJUDGE_CHAIN_GAP_MS);
        return;
      case "busy":
      case "spent":
      case "failed":
      case "unavailable":
        this.#host.wakeAt(this.#host.now() + REJUDGE_RETRY_MS);
        return;
    }
  }

  async #pass(counts: Counts): Promise<RejudgeEnded> {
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
      if (this.done) {
        return this.#finish();
      }
      if (counts.calls >= REJUDGE_CHAIN_CALLS) {
        return "chained";
      }
    }
  }

  /** One batch asked, answered and written, and the pass moved past it; "failed" when the model gave no answer and the batch is tried again on the next run. */
  async #go(model: LabelModel, batch: Batch, counts: Counts): Promise<RejudgeEnded | undefined> {
    counts.looked += batch.passed;
    counts.kept_out += batch.leftOut;
    if (batch.asks.length === 0) {
      this.#advance(batch.through, batch.passed, 0);
      return undefined;
    }
    counts.sent += batch.asks.length;
    const answered = await this.#call(model, batch.asks, counts);
    if (answered === "spent") {
      return "spent";
    }
    const released = answered === undefined ? undefined : await this.#let(answered, batch, counts);
    if (released === undefined && !this.#giveUp()) {
      return "failed";
    }
    const back = released ?? [];
    counts.released += back.length;
    this.#advance(batch.through, batch.passed, back.length);
    if (back.length > 0) {
      this.#host.wrote?.();
    }
    return undefined;
  }

  /** A batch the model did not answer: tried again on the next run, and passed over after `MAX_FAILED_TRIES`, its marks left as they are. */
  #giveUp(): boolean {
    const tries = this.#failedTries() + 1;
    if (tries < MAX_FAILED_TRIES) {
      this.#host.storage.kv.put(FAILS_KEY, tries);
      return false;
    }
    this.#host.storage.kv.delete(FAILS_KEY);
    return true;
  }

  /** The answer read, and the marks it is sure about let go; the notes that were. */
  async #let(answer: string, batch: Batch, counts: Counts): Promise<readonly Note[]> {
    this.#host.storage.kv.delete(FAILS_KEY);
    const read = readRejudgeAnswer(
      answer,
      batch.asks.map((ask) => ask.n),
    );
    counts.unscored += batch.asks.length - read.scores.size;
    counts.steered += read.steered ? 1 : 0;
    return this.#release(releasable(read), batch.versions, counts);
  }

  /** The pass is over: the journal hears of the facts beyond the rows it named, once. */
  #finish(): RejudgeEnded {
    const more = (this.#state()?.released ?? 0) - REJUDGE_JOURNAL_ROWS;
    if (more > 0) {
      this.#host.journal([], more);
    }
    return "done";
  }

  /**
   * In one step: the setting and the notes, read together, and the next stretch of them to look at: after the id the pass has passed, up to the
   * newest id it covers or `REJUDGE_BATCH` marks to ask about. Sets the pass up the first time (the newest id). `through` is the last id the stretch
   * covers, `passed` how many marks nobody asked about it passed.
   */
  async #next(): Promise<"off" | "unavailable" | "done" | Batch> {
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return "unavailable";
    }
    if (keeping.state === "set" && !keeping.keeping.remember) {
      return "off";
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const notes = [...(await this.#host.notes.list({ limit: MAX_NOTES }))].sort((one, other) => one.id - other.id);
    const state = this.#state() ?? this.#begin(notes);
    if (state.done) {
      return "done";
    }
    return stretch(notes, state, leaveOut);
  }

  /** The first time: the pass covers the notes kept now. */
  #begin(notes: readonly Note[]): State {
    const upto = notes.reduce((newest, note) => Math.max(newest, note.id), 0);
    const state: State = { upto, next: 0, released: 0, looked: 0, done: upto === 0 };
    this.#put(state);
    return state;
  }

  /** The pass has passed `through`, having looked at `passed` marks and let `released` go. */
  #advance(through: number, passed: number, released: number): void {
    const state = this.#state();
    if (state !== undefined) {
      this.#put({
        ...state,
        next: Math.max(state.next, through),
        looked: state.looked + passed,
        released: state.released + released,
        done: state.done || through >= state.upto,
      });
    }
  }

  /** Each note let go, in one step as your Sylo's change; the notes that were. A note that changed meanwhile, or whose mark is chosen, is left as it is. */
  async #release(ids: readonly number[], versions: ReadonlyMap<number, number>, counts: Counts): Promise<readonly Note[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.#host.step(async (notes) => {
      const released: Note[] = [];
      // The journal is told of each fact in this same step, up to its rows, so a fact let go is never one it was not told of.
      let rows = Math.max(0, REJUDGE_JOURNAL_ROWS - (this.#state()?.released ?? 0));
      for (const id of ids) {
        const version = versions.get(id);
        if (version === undefined) {
          continue;
        }
        const edit = await notes.edit(id, version, { released: true }, this.#host.now(), "sylo");
        if (edit.outcome === "done" && edit.was !== undefined && edit.was.sensitive === true && edit.note.sensitive !== true) {
          released.push(edit.note);
          if (rows > 0) {
            rows -= 1;
            this.#host.journal([edit.note], 0);
          }
        } else {
          counts.stale += 1;
        }
      }
      return released;
    });
  }

  /**
   * The call, outside any step, cut off after `CALL_MS`; the account's guard books what it cost. The answer's text, or none; "spent" where the guard sent
   * nothing, as the account's day is used up.
   */
  async #call(model: LabelModel, asks: readonly RejudgeAsk[], counts: Counts): Promise<string | undefined | "spent"> {
    const request = rejudgeRequest(asks);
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

  #failedTries(): number {
    const held: unknown = this.#host.storage.kv.get(FAILS_KEY);
    return typeof held === "number" && Number.isSafeInteger(held) && held >= 0 ? held : 0;
  }

  #state(): State | undefined {
    const held: unknown = this.#host.storage.kv.get(STATE_KEY);
    if (typeof held !== "object" || held === null) {
      return undefined;
    }
    const { upto, next, released, looked, done } = held as Record<string, unknown>;
    const count = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined);
    const [a, b, c, d] = [count(upto), count(next), count(released), count(looked)];
    return a === undefined || b === undefined || c === undefined || d === undefined
      ? undefined
      : { upto: a, next: b, released: c, looked: d, done: done === true };
  }

  #put(state: State): void {
    this.#host.storage.kv.put(STATE_KEY, state);
  }
}

/** The next stretch of `notes` (in order of id) after what the pass has passed, up to the newest id it covers or `REJUDGE_BATCH` marks to ask about. */
function stretch(notes: readonly Note[], state: State, leaveOut: readonly string[]): Batch {
  const asks: RejudgeAsk[] = [];
  const versions = new Map<number, number>();
  let through = state.upto;
  let passed = 0;
  let leftOut = 0;
  for (const note of notes) {
    if (note.id <= state.next || note.sensitive !== true) {
      continue;
    }
    if (note.id > state.upto) {
      break;
    }
    passed += 1;
    if (!rejudgeable(note) || note.faded === true) {
      continue;
    }
    if (leftOutBy(leaveOut, [note.text, note.topic, note.key, note.value, ...(note.about ?? []).map((subject) => subject.name)])) {
      leftOut += 1;
      continue;
    }
    asks.push({ n: note.id, text: note.text });
    versions.set(note.id, note.version);
    if (asks.length === REJUDGE_BATCH) {
      through = note.id;
      break;
    }
  }
  return { asks, versions, through, passed, leftOut };
}
