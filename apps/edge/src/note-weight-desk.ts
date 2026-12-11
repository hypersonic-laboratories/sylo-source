// The one-time rating of the notes already kept, by the sort of thing each is (`@sylo/loop/note-weight`): what was said only in passing (a one-off ask,
// a how-to, a task for today) becomes "a little", so it is no longer written into the person's pages and fades unless it comes up again; a lasting fact
// the old taste rating (0.3) held down is lifted to "some". A note that holds a way to reach somebody (an email, a phone number) is marked sensitive by code
// alone, so it is masked and never prose. Every page one of them was written into is then written again by the pages' own pass, which stops reading them.
//
// - Once per `WEIGHT_VERSION`. The pass goes through the notes in order of id and keeps how far it got (`next`); it is done when it reaches the newest
//   note there was when it began, and until then the pages' pass counts only what a rubric rates under 0.25 as "a little" (`done`).
// - The background model, never the turn's: a sensitive note is never sent. Only while a device is connected, keys are held and nothing runs, at most
//   `WEIGHT_CALLS_A_DAY` calls a day, booked on the account's spend by the model's own guard.
// - Reversible: only the notes' numbers, the importance each had and whether it was short are kept (`LOG_KEY`), never a word; a note is put back with
//   `sylo note edit`, or by the person in the app, and a page follows its notes.
//
// Nothing here keeps or logs a note's words or the model's answer: the log holds counts, codes, durations and spend.
import { LASTING_RATING, LITTLE_RATING, rated, readWeighAnswer, WEIGH_BATCH, type WeighAsk, weighAsk, weighable, weighRequest } from "@sylo/loop/note-weight";
import { contactShaped } from "@sylo/loop/sensitive";
import { MAX_NOTES, type Note, type NoteStore } from "@sylo/loop/store";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import type { LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** The pass's version: a later one rates the notes again from where the notes then are. */
export const WEIGHT_VERSION = 1;
/** The most calls the pass makes in the person's day (UTC): about 1,200 notes. */
export const WEIGHT_CALLS_A_DAY = 30;
/** The most calls one wake makes; what is left waits for the next. */
const CALLS_A_WAKE = 6;
const CALL_MS = 60_000;
/** The most notes the undo list holds; past it the pass still runs and keeps the first of them. */
export const WEIGHT_LOG_MAX = 3000;

const STATE_KEY = "notes.weight";
const DAY_KEY = "notes.weight.day";
/** Whether the seed's notes were put back as they were (the first version of the pass rated them by mistake): 1 once; and how many tries it took. */
const FIXED_KEY = "notes.weight.fixed";
const FIX_TRIES_KEY = "notes.weight.fixtries";
const FIX_TRIES = 3;
/** What the pass changed, to put back: `[id, importance it had (null for none), whether it was short, what it did]`. */
const LOG_KEY = "notes.weight.log";

interface State {
  readonly version: number;
  readonly upto: number;
  readonly next: number;
  readonly masked: boolean;
  readonly done: boolean;
}

type Undo = readonly [id: number, importance: number | null, short: boolean, what: "little" | "lasting" | "masked"];

interface Counts {
  calls: number;
  costUsd: number;
  sent: number;
  little: number;
  lasting: number;
  masked: number;
  restored: number;
}

export interface NoteWeightHost {
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly notes: Pick<NoteStore, "list">;
  /** Runs `task` as one step among the object's other changes of the notes, which tells every connection of a changed note. */
  readonly step: <T>(task: (notes: Pick<NoteStore, "edit">) => Promise<T>) => Promise<T>;
  /** The background model under the account's guard; none where none is configured. */
  readonly model: () => LabelModel | undefined;
  readonly ready: () => boolean;
  /** Whether a device of the person's is connected: no paid call runs without one. */
  readonly connected: () => boolean;
  readonly busy: () => boolean;
  /** The ids of the notes the seed made (the person's page, their Sylo's, the guide's): their own words, which the pass never rates. */
  readonly seeded: () => ReadonlySet<number>;
  /** Called once the pass changed any note, so the pages are written again. */
  readonly changed: () => void;
  readonly keepAlive: (work: Promise<unknown>) => void;
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
  readonly log?: Log;
}

/** Whether `note` is still as the pass left it: kept, not the person's, not weighed by them, and at the weight the pass gave it. */
function asRated(note: Note, what: "little" | "lasting" | "masked"): boolean {
  const gave = what === "lasting" ? LASTING_RATING : LITTLE_RATING;
  return note.faded !== true && note.by !== "you" && note.importanceBy !== "you" && note.importance === gave;
}

function outcomeOf(done: boolean, failed: boolean): "done" | "held" | "failed" {
  if (done) {
    return "done";
  }
  return failed ? "failed" : "held";
}

export class NoteWeightDesk {
  readonly #host: NoteWeightHost;
  readonly #log: Log;
  #pass: Promise<void> | undefined;

  constructor(host: NoteWeightHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Whether every note has been rated by the sort of thing it is. */
  get done(): boolean {
    return this.#state()?.done === true;
  }

  /** Starts a stretch of the pass when it can run now; never waits for it. */
  wake(): void {
    const fixed = this.#host.storage.kv.get(FIXED_KEY) === 1;
    if (this.#pass !== undefined || (this.done && fixed) || !this.#host.ready()) {
      return;
    }
    // the repair of a pass the first version finished is code alone, short, and waits for nothing; the rating needs a device, a model and a quiet object
    const repairing = this.done && !fixed;
    if (!repairing && (this.#host.busy() || !this.#host.connected() || this.#host.model() === undefined)) {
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

  /** One stretch: the code-only marking first, then up to `CALLS_A_WAKE` batches of the notes that may be rated, from where the pass got to. */
  async run(): Promise<void> {
    const started = this.#host.now();
    const notes = [...(await this.#host.notes.list({ limit: MAX_NOTES }))].sort((one, other) => one.id - other.id);
    const held = this.#state();
    const state: State = held ?? { version: WEIGHT_VERSION, upto: notes.at(-1)?.id ?? 0, next: 0, masked: false, done: false };
    if (held === undefined) {
      // The newest note when the pass began bounds it, however many stretches it takes.
      this.#host.storage.kv.put(STATE_KEY, state);
    }
    const counts: Counts = { calls: 0, costUsd: 0, sent: 0, little: 0, lasting: 0, masked: 0, restored: 0 };
    if (!(await this.#restore(notes, counts))) {
      this.#told("failed", counts, started);
      return;
    }
    const masked = state.masked || (await this.#mask(notes, counts));
    this.#host.storage.kv.put(STATE_KEY, { ...state, masked });
    // a note that gives a way to reach somebody is never sent, whether or not the marking has reached it yet
    const seeded = this.#host.seeded();
    const left = notes.filter((note) => note.id > state.next && note.id <= state.upto && weighable(note) && !contactShaped(note.text) && !seeded.has(note.id));
    const weighed = masked ? await this.#weigh(left, state.next, counts) : { next: state.next, failed: false };
    const done = masked && !weighed.failed && left.every((note) => note.id <= weighed.next);
    this.#host.storage.kv.put(STATE_KEY, { ...state, masked, next: done ? state.upto : weighed.next, done });
    this.#told(outcomeOf(done, weighed.failed), counts, started);
  }

  /** Asks about the notes `left` in batches, from after `next`; where it got to, and whether a call or the store failed. */
  async #weigh(left: readonly Note[], from: number, counts: Counts): Promise<{ readonly next: number; readonly failed: boolean }> {
    let next = from;
    for (let at = 0; at < left.length && counts.calls < CALLS_A_WAKE && this.#dayAllows(); at += WEIGH_BATCH) {
      const batch = left.slice(at, at + WEIGH_BATCH);
      const model = this.#host.model();
      if (model === undefined || this.#host.busy()) {
        break;
      }
      const asks = batch.map(weighAsk);
      const text = await this.#call(model, asks, counts);
      counts.sent += text === undefined ? 0 : batch.length;
      // A call that failed, or keys that went, or a store that can't be read: the batch is asked about again in a later stretch.
      if (text === undefined || !(await this.#apply(batch, text, asks, counts))) {
        return { next, failed: true };
      }
      next = batch.at(-1)?.id ?? next;
      this.#host.storage.kv.put(STATE_KEY, { ...(this.#state() as State), next, done: false });
    }
    return { next, failed: false };
  }

  #told(outcome: "done" | "held" | "failed", counts: Counts, started: number): void {
    this.#log("notes.weighed", {
      outcome,
      calls: counts.calls,
      sent: counts.sent,
      little: counts.little,
      lasting: counts.lasting,
      masked: counts.masked,
      restored: counts.restored,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      ms: this.#host.now() - started,
    });
    if (counts.little + counts.lasting + counts.masked + counts.restored > 0 || outcome === "done") {
      this.#host.changed();
    }
  }

  /**
   * Puts the seed's own notes back as they were before the first version of the pass rated them (it did not know them for the seed's): once, from the undo
   * list, newest change first so the oldest lands last. False when the keys went before it was through.
   */
  async #restore(notes: readonly Note[], counts: Counts): Promise<boolean> {
    if (this.#host.storage.kv.get(FIXED_KEY) === 1) {
      return true;
    }
    const seeded = this.#host.seeded();
    const log = this.#host.storage.kv.get<Undo[]>(LOG_KEY) ?? [];
    const failed = await this.#putBack(notes, log, seeded, counts);
    if (failed === "locked") {
      return false;
    }
    const tries = (this.#host.storage.kv.get<number>(FIX_TRIES_KEY) ?? 0) + 1;
    if (failed > 0 && tries < FIX_TRIES) {
      // an edit that did not go through (the note moved on between the read and the edit): tried again in a later stretch
      this.#host.storage.kv.put(FIX_TRIES_KEY, tries);
      return true;
    }
    this.#host.storage.kv.put(
      LOG_KEY,
      log.filter(([id]) => !seeded.has(id)),
    );
    this.#host.storage.kv.put(FIXED_KEY, 1);
    return true;
  }

  /** Puts each seed note of the undo list back as it was, the first entry of a note being how it was before the pass: how many edits did not go through, or `locked`. */
  async #putBack(notes: readonly Note[], log: readonly Undo[], seeded: ReadonlySet<number>, counts: Counts): Promise<number | "locked"> {
    const byId = new Map(notes.map((note) => [note.id, note]));
    const seen = new Set<number>();
    let failed = 0;
    for (const [id, importance, short, what] of log) {
      const note = byId.get(id);
      if (!seeded.has(id) || what === "masked" || note === undefined || seen.has(id) || !asRated(note, what)) {
        continue;
      }
      seen.add(id);
      const made = await this.#edit(note, { ...(importance === null ? {} : { importance }), horizon: short ? "short" : "long" });
      if (made === "locked") {
        return made;
      }
      counts.restored += made ? 1 : 0;
      failed += made ? 0 : 1;
    }
    return failed;
  }

  /** Marks sensitive every readable note that gives a way to reach somebody; false when the keys went before it was through. */
  async #mask(notes: readonly Note[], counts: Counts): Promise<boolean> {
    for (const note of notes.filter((each) => each.faded !== true && each.sensitive !== true && each.unmarked !== true && contactShaped(each.text))) {
      const edit = await this.#edit(note, { sensitive: true });
      if (edit === "locked") {
        return false;
      }
      if (edit) {
        counts.masked += 1;
        this.#remember([note.id, note.importance ?? null, note.horizon === "short", "masked"]);
      }
    }
    return true;
  }

  /** One change of `note` as your Sylo's, at the version it was read at: whether it was made, or `locked` when the keys went. */
  async #edit(note: Note, change: Parameters<NoteStore["edit"]>[2]): Promise<boolean | "locked"> {
    const edit = await this.#host
      .step((store) => store.edit(note.id, note.version, change, this.#host.now(), "sylo"))
      .catch((error: unknown) => (error instanceof SealedStoreLocked ? "locked" : undefined));
    return edit === "locked" ? edit : edit?.outcome === "done";
  }

  /** One call, booked on the day whether it answered or not; no text when it failed or ran out of time. */
  async #call(model: LabelModel, asks: readonly WeighAsk[], counts: Counts): Promise<string | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALL_MS);
    counts.calls += 1;
    try {
      const answer = await untilAborted(model({ ...weighRequest(asks), signal: controller.signal }), controller.signal);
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

  /** Rates each note the answer names; false when the keys went before the batch was through. */
  async #apply(batch: readonly Note[], text: string, asks: readonly WeighAsk[], counts: Counts): Promise<boolean> {
    const answer = readWeighAnswer(text, asks);
    const byId = new Map(batch.map((note) => [note.id, note]));
    for (const verdict of ["little", "lasting"] as const) {
      for (const note of answer[verdict].flatMap((id) => byId.get(id) ?? [])) {
        const made = await this.#rate(note, verdict);
        if (made === "locked") {
          return false;
        }
        if (made) {
          counts[verdict] += 1;
          this.#remember([note.id, note.importance ?? null, note.horizon === "short", verdict]);
        }
      }
    }
    return true;
  }

  /** One note rated as the answer says: whether it was changed, or `locked` when the keys went. */
  async #rate(note: Note, verdict: "little" | "lasting"): Promise<boolean | "locked"> {
    const importance = rated(note, verdict);
    if (importance === undefined) {
      return false;
    }
    return this.#edit(note, verdict === "little" ? { importance, horizon: "short" } : { importance });
  }

  #remember(change: Undo): void {
    const held = this.#host.storage.kv.get<Undo[]>(LOG_KEY) ?? [];
    if (held.length < WEIGHT_LOG_MAX) {
      this.#host.storage.kv.put(LOG_KEY, [...held, change]);
    }
  }

  #state(): State | undefined {
    const state = this.#host.storage.kv.get<State>(STATE_KEY);
    return state !== undefined && state.version === WEIGHT_VERSION && typeof state.upto === "number" && typeof state.next === "number" ? state : undefined;
  }

  #today(): string {
    return new Date(this.#host.now()).toISOString().slice(0, 10);
  }

  #dayAllows(): boolean {
    const day = this.#host.storage.kv.get<{ day: string; calls: number }>(DAY_KEY);
    return day?.day !== this.#today() || day.calls < WEIGHT_CALLS_A_DAY;
  }

  #book(): void {
    const day = this.#host.storage.kv.get<{ day: string; calls: number }>(DAY_KEY);
    const calls = day?.day === this.#today() ? day.calls + 1 : 1;
    this.#host.storage.kv.put(DAY_KEY, { day: this.#today(), calls });
  }
}
