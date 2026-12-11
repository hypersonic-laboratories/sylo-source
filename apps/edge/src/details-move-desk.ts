// The one-time move of the person's details out of their notes (client protocol, rule 834): a note about the person that states one of their own
// details (a phone number kept before details were apart) is copied into the details, and archived as faded when it says nothing else, so it no
// longer reaches a turn as a plain fact. `@sylo/loop/details-move` holds the rules: which notes, the question, the strict reading of the answer.
//
// - Once. The pass goes through the notes in order of id and keeps how far it got (`next`); a note it passed is never asked about again, and it is
//   done when it reaches the newest note there was when it began. A detail said again is the same detail (`applyDetailChange`), so a pass a restart
//   cut off and made again adds nothing twice; an archived note is never looked at again.
// - The turn's model, under the account's guard, never the background model: a note may be sensitive, and the turn's model reads those in a turn.
//   Only while the person is connected, keys are held and nothing runs, at most `MOVE_CALLS_A_DAY` calls a day, booked on the account's spend.
// - Only the words of a note about the person themselves that holds an @ or five digits or more are sent, with its number, in one fenced block.
//
// Nothing here keeps or logs a note's words, a detail or the model's answer: the log holds counts, codes, durations and spend.
import { MOVE_BATCH, MOVE_MAX_POINTS, type MoveAsk, type MoveFound, movable, moveAsk, moveRequest, readMoveAnswer } from "@sylo/loop/details-move";
import { holdsDetail } from "@sylo/loop/sensitive";
import { MAX_NOTES, type Note, type NoteStore } from "@sylo/loop/store";
import type { DetailChange, WriteOrigin } from "@sylo/protocol/client/details";
import { othersIn, ownDetail } from "./fact-writer.ts";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import type { LabelModel } from "./note-labels.ts";

/** The most calls the pass makes in the person's day (UTC): about 200 notes. */
export const MOVE_CALLS_A_DAY = 10;
/** The most calls one wake makes; what is left waits for the next. */
const CALLS_A_WAKE = 3;
const CALL_MS = 60_000;

/**
 * The pass's version. The second goes through the notes again for a detail a note kept besides other words (the first left such a note readable, so it
 * stayed in prose): it is marked sensitive now, masked and out of the pages. It asks the model only about the notes the first never reached; the
 * ones it did reach are masked by code when they hold a detail the person keeps now, and nothing is put back that the person took out since.
 * The third moves, by code and with no call, the notes that state the person's own birthday or name as a typed fact (`ownDetail`), so each lives
 * in Personal Info alone (rule 832); the second's work stands.
 */
export const MOVE_VERSION = 3;
/** Where the pass is: its version, the newest id it covers, the id it has passed, and whether it is done. */
const STATE_KEY = "details.move";
/** The day's calls: the UTC day and how many. */
const DAY_KEY = "details.move.day";

interface Counts {
  calls: number;
  costUsd: number;
  sent: number;
  moved: number;
  archived: number;
  masked: number;
}

interface State {
  readonly version?: number;
  readonly upto: number;
  readonly next: number;
  readonly done: boolean;
  /** The newest note an earlier version covered: the notes up to it are not asked about again, only masked when they hold a kept detail. */
  readonly covered?: number;
  /** Whether those have been looked over. */
  readonly looked?: boolean;
  /** Whether the notes that state the person's own birthday or name have been moved (version 3). */
  readonly typed?: boolean;
}

export interface DetailsMoveHost {
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly notes: Pick<NoteStore, "list">;
  /** Runs `task` as one step among the object's other changes of the notes, which tells every connection of an archived note. */
  readonly step: <T>(task: (notes: Pick<NoteStore, "edit">) => Promise<T>) => Promise<T>;
  /** Keeps a detail, as `sylo details add` would, and tells every connection of it; `no_keys` or `unavailable` when it can't now. */
  readonly keep: (change: DetailChange, origin?: WriteOrigin) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
  /** The turn's model under the account's guard; none where none is configured. */
  readonly model: () => LabelModel | undefined;
  readonly ready: () => boolean;
  /** Whether a device of the person's is connected: no paid call runs without one. */
  readonly connected: () => boolean;
  readonly busy: () => boolean;
  /** The values of the details the person keeps, whose words no note may hold; throws what the store throws. */
  readonly values?: () => Promise<readonly string[]>;
  /** Called once the pass archived or masked a note, so the pages are written again without it. */
  readonly changed?: () => void;
  readonly keepAlive: (work: Promise<unknown>) => void;
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
  readonly log?: Log;
}

export class DetailsMoveDesk {
  readonly #host: DetailsMoveHost;
  readonly #log: Log;
  #pass: Promise<void> | undefined;

  constructor(host: DetailsMoveHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  get done(): boolean {
    return this.#state()?.done === true;
  }

  /** Starts a stretch of the pass when it can run now; never waits for it. */
  wake(): void {
    if (this.#pass !== undefined || this.done || !this.#host.ready() || !this.#host.connected() || this.#host.busy() || this.#host.model() === undefined) {
      return;
    }
    const pass = this.run()
      .catch((error: unknown) => this.#host.failed(error))
      .finally(() => {
        this.#pass = undefined;
      });
    this.#pass = pass;
    this.#host.keepAlive(pass);
  }

  /** One stretch: up to `CALLS_A_WAKE` batches of the notes that may hold a detail, from where the pass got to. */
  async run(): Promise<void> {
    const started = this.#host.now();
    const notes = [...(await this.#host.notes.list({ limit: MAX_NOTES }))].sort((one, other) => one.id - other.id);
    const held = this.#state();
    const state: State = held ?? { version: MOVE_VERSION, upto: notes.at(-1)?.id ?? 0, next: 0, done: false, ...this.#earlier() };
    if (held === undefined) {
      // The newest note when the pass began bounds it, however many stretches it takes.
      this.#host.storage.kv.put(STATE_KEY, state satisfies State);
    }
    const counts: Counts = { calls: 0, costUsd: 0, sent: 0, moved: 0, archived: 0, masked: 0 };
    if (state.typed !== true) {
      if (!(await this.#movePersonal(notes, counts))) {
        this.#told("failed", counts, started);
        return;
      }
      this.#host.storage.kv.put(STATE_KEY, { ...(this.#state() as State), typed: true } satisfies State);
    }
    if (state.covered !== undefined && state.looked !== true && !(await this.#lookOver(notes, state.covered, counts))) {
      this.#told("failed", counts, started);
      return;
    }
    const covered = state.covered ?? 0;
    const left = notes.filter((note) => note.id > Math.max(state.next, covered) && note.id <= state.upto && note.faded !== true && movable(note));
    const asked = await this.#ask(left, Math.max(state.next, covered), counts);
    const next = asked.next;
    let outcome: "done" | "held" | "failed" = asked.outcome;
    if (outcome !== "failed" && left.every((note) => note.id <= next)) {
      outcome = "done";
      this.#host.storage.kv.put(STATE_KEY, { ...(this.#state() as State), next: state.upto, done: true } satisfies State);
    }
    this.#told(outcome, counts, started);
  }

  /** Asks about the notes `left` in batches, from after `from`: where it got to, and why it stopped. */
  async #ask(left: readonly Note[], from: number, counts: Counts): Promise<{ readonly next: number; readonly outcome: "held" | "failed" }> {
    let next = from;
    for (let at = 0; at < left.length && counts.calls < CALLS_A_WAKE && this.#dayAllows(); at += MOVE_BATCH) {
      const batch = left.slice(at, at + MOVE_BATCH);
      const model = this.#host.model();
      if (model === undefined || this.#host.busy()) {
        break;
      }
      const text = await this.#call(model, batch.map(moveAsk), counts);
      counts.sent += text === undefined ? 0 : batch.length;
      // A call that failed, or keys that went, or a store that can't be read: the batch is asked about again in a later stretch, and a detail kept already is the same one.
      if (text === undefined || !(await this.#apply(batch, readMoveAnswer(text, batch.map(moveAsk)), counts))) {
        return { next, outcome: "failed" };
      }
      next = batch.at(-1)?.id ?? next;
      this.#host.storage.kv.put(STATE_KEY, { ...(this.#state() as State), next, done: false } satisfies State);
    }
    return { next, outcome: "held" };
  }

  /**
   * The notes that state the person's own birthday or name as a typed fact, kept as details and archived: no call, the value is the note's own. A note the
   * person wrote is left to them. False when the keys went or the details can't be read now: the pass waits and asks again, and a detail kept already is the same one.
   */
  async #movePersonal(notes: readonly Note[], counts: Counts): Promise<boolean> {
    const others = othersIn(notes);
    for (const note of notes.filter((each) => each.faded !== true && each.by !== "you" && each.importanceBy !== "you")) {
      const detail = ownDetail(note, others);
      if (detail === undefined) {
        continue;
      }
      const kept = await this.#host.keep({ op: "put", detail });
      if (!kept.ok && (kept.code === "no_keys" || kept.code === "unavailable")) {
        return false;
      }
      if (kept.ok) {
        counts.moved += 1;
        await this.#settle(note, true, counts);
      }
    }
    return true;
  }

  /** The notes an earlier version covered, masked by code when they hold a detail the person keeps now; false when the details can't be read. */
  async #lookOver(notes: readonly Note[], covered: number, counts: Counts): Promise<boolean> {
    const values = await this.#host.values?.().catch(() => undefined);
    if (values === undefined) {
      return false;
    }
    for (const note of notes.filter((each) => each.id <= covered && each.faded !== true && each.sensitive !== true && each.unmarked !== true)) {
      if (holdsDetail(note.text, values)) {
        await this.#settle(note, false, counts);
      }
    }
    this.#host.storage.kv.put(STATE_KEY, { ...(this.#state() as State), looked: true } satisfies State);
    return true;
  }

  /** What an earlier version of the pass covered: the newest note it reached, none when it never ran or never got anywhere. */
  #earlier(): { readonly covered: number } | Record<string, never> {
    const state = this.#host.storage.kv.get<State>(STATE_KEY);
    return state !== undefined && (state.version ?? 1) < MOVE_VERSION && typeof state.next === "number" && state.next > 0 ? { covered: state.next } : {};
  }

  #told(outcome: "done" | "held" | "failed", counts: Counts, started: number): void {
    this.#log("details.moved", {
      outcome,
      calls: counts.calls,
      sent: counts.sent,
      moved: counts.moved,
      archived: counts.archived,
      masked: counts.masked,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      ms: this.#host.now() - started,
    });
    if (counts.archived + counts.masked > 0) {
      this.#host.changed?.();
    }
  }

  /** One call, booked on the day whether it answered or not; no text when it failed or ran out of time. */
  async #call(model: LabelModel, asks: readonly MoveAsk[], counts: Counts): Promise<string | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALL_MS);
    counts.calls += 1;
    try {
      const answer = await untilAborted(model({ ...moveRequest(asks), signal: controller.signal }), controller.signal);
      counts.costUsd += Number.isFinite(answer.costUsd) && answer.costUsd > 0 ? answer.costUsd : 0;
      return answer.text;
    } catch (error) {
      if (!controller.signal.aborted) {
        this.#host.failed(error);
      }
      return undefined;
    } finally {
      clearTimeout(timer);
      this.#book();
    }
  }

  /** Keeps each detail found, and archives a note that says nothing else and was shown whole, at the version it was read at. */
  async #apply(batch: readonly Note[], found: readonly MoveFound[], counts: Counts): Promise<boolean> {
    const byId = new Map(batch.map((note) => [note.id, note]));
    for (const each of found) {
      const note = byId.get(each.n);
      if (note === undefined) {
        continue;
      }
      const kept = await this.#host.keep({ op: "put", detail: each.detail }, { says: each.says, quotes: each.quotes });
      if (!kept.ok && (kept.code === "no_keys" || kept.code === "unavailable")) {
        return false;
      }
      if (!kept.ok) {
        continue;
      }
      counts.moved += 1;
      await this.#settle(note, each.whole && [...note.text].length <= MOVE_MAX_POINTS, counts);
    }
    return true;
  }

  /** A note whose detail is kept: archived when it said nothing else; else, so a detail is never in prose, masked and left a note. */
  async #settle(note: Note, whole: boolean, counts: Counts): Promise<void> {
    if (!whole && (note.sensitive === true || note.unmarked === true)) {
      return;
    }
    const change = whole ? { faded: true } : { sensitive: true };
    const edit = await this.#host.step((notes) => notes.edit(note.id, note.version, change, this.#host.now(), "sylo"));
    counts[whole ? "archived" : "masked"] += edit.outcome === "done" ? 1 : 0;
  }

  #state(): State | undefined {
    const state = this.#host.storage.kv.get<State>(STATE_KEY);
    return state !== undefined && (state.version ?? 1) === MOVE_VERSION && typeof state.upto === "number" && typeof state.next === "number" ? state : undefined;
  }

  #today(): string {
    return new Date(this.#host.now()).toISOString().slice(0, 10);
  }

  #dayAllows(): boolean {
    const day = this.#host.storage.kv.get<{ day: string; calls: number }>(DAY_KEY);
    return day?.day !== this.#today() || day.calls < MOVE_CALLS_A_DAY;
  }

  #book(): void {
    const day = this.#host.storage.kv.get<{ day: string; calls: number }>(DAY_KEY);
    const calls = day?.day === this.#today() ? day.calls + 1 : 1;
    this.#host.storage.kv.put(DAY_KEY, { day: this.#today(), calls });
  }
}
