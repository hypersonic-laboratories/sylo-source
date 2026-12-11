// The one-time clean-up of notes that are about their Sylo's own working state ("Has a saved npmjs.com login in the Chrome browser", "Their phone is paired
// with the Mac", "The sign-in test passed on eight sites"), kept before the sweep and `sylo note add` were held to the person's life. A model judges each
// note (`@sylo/loop/note-own-state`, the question the sweep's `assistant` flag and the note-add check ask) and the ones it confirms are archived, kept as
// history (`faded`, no word removed), so the person can put one back.
//
// - For every account on staging (a home of a staging account too), and nowhere else: never in production, never locally. It was once behind a flag that named
//   accounts, and an account the flag did not name kept its notes (the flag is gone; no one has to name an account).
// - Only notes your Sylo kept (`by` `sylo`), not archived, not sensitive, not pinned by the person, whose words fit the call whole. The person's own words,
//   an import's notes and a pinned note are never looked at.
// - Each batch is asked twice (the second time in the other order), and a note is archived only when both answers confirm it.
// - Each batch carries two canaries (one plainly Sylo's own state, one plainly the person's life). A batch whose answer does not flag the first and clear the
//   second is one the notes steered, and none of it is archived. An answer that is missing, odd or about a note not asked leaves that note as it is.
// - A model sometimes drops a canary or a note from a long batch without any note steering it, so a batch (or the notes of it) that came back steered or unread
//   is asked again in smaller groups, each with its own canaries and both orders, a few calls' worth a batch; what is still unsettled is left as it is.
// - Once per store for `apply`: the pass keeps how far it got and a marker that it finished, under the store's own marker. A pass cut short (a turn
//   running, a failed call, the calls of one wake spent) is tried again by the object's alarm after `CLEANUP_RETRY_MS`, until it finishes. `dry` keeps nothing.
//
// Nothing here keeps or logs a note's words, an id or the model's answer: the log holds counts, outcomes and cost.
import { fitsTheCall, OWN_STATE_BATCH, type OwnStateAsk, type OwnStateRead, ownStateRequest, readOwnStateAnswer } from "@sylo/loop/note-own-state";
import { type KeepingRead, MAX_NOTES, type Note, type NoteStore } from "@sylo/loop/store";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { cryptoEnvironment, type Deployment } from "./env.ts";
import { type Log, logEvent, microUsd } from "./log.ts";
import { loopModeAccount } from "./loop-wiring.ts";
import { untilAborted } from "./model/abort.ts";
import type { LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { KeptValues } from "./turn-names.ts";

/** The most calls one wake makes; what is left waits for the next wake. */
export const CLEANUP_CALLS_PER_WAKE = 40; // two calls a batch of 20 notes
/** The longest a call is waited for. */
const CALL_MS = 60_000;
/** The most notes one stretch reads from the store. */
const PAGE_NOTES = 200;
/** How long a pass cut short waits for the alarm to take it up again. */
export const CLEANUP_RETRY_MS = 5 * 60_000;
/** What a batch has left for asking again, in calls. */
interface Spend {
  left: number;
}
/** How many calls in a row may fail before the pass stops for this wake. */
const MAX_FAILED_CALLS = 3;
/** The most calls one batch may spend asking its steered or unread notes again in smaller groups, past the first two. */
const AGAIN_CALLS_PER_BATCH = 12;
/** How far the pass got: the newest id it has passed. The keys are v3: a store the v2 pass finished with batches steered or unread is gone over once more, as an archived note is passed by. */
const NEXT_KEY = "notes.own_state_cleanup.v3.next";
/** The marker of the store the pass finished. */
const DONE_KEY = "notes.own_state_cleanup.v3.done";

/**
 * What the pass does for the Sylo `name` in `deployment`: `apply` for every account on staging (a home of a staging account too), once per store; undefined
 * everywhere else (production, local, an unknown deployment, a name that is no account's), whatever is set. `dry` stays for a caller that counts alone.
 */
export function cleanupModeFor(deployment: Deployment | undefined, homeEnvironment: string | undefined, name: string | undefined): "apply" | undefined {
  return loopModeAccount(name) !== undefined && cryptoEnvironment(deployment, homeEnvironment) === "staging" ? "apply" : undefined;
}

export interface OwnStateCleanupHost {
  readonly notes: Pick<NoteStore, "list">;
  /** Runs `task` in the order frames are handled with the notes as the pass writes them: one step, told to every connection as a sweep's change is. */
  readonly step: <T>(task: (notes: Pick<NoteStore, "edit">) => Promise<T>) => Promise<T>;
  /** Runs `task` in the order frames are handled: every read of the store goes through it, and no model call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly kept: KeptValues;
  /** The marker of the store the note ids belong to. */
  readonly marker: () => string;
  /** The model a call uses, read when one starts; undefined where none is configured. Background work. */
  readonly model: () => LabelModel | undefined;
  /** The person's setting for what Sylo keeps, as it is when asked: a pass makes no call while they have remembering off, and leaves out the topics they left out. */
  readonly keeping: () => Promise<KeepingRead>;
  /** Whether the store can be read now. */
  readonly ready: () => boolean;
  /** Sets the object's alarm for `at`, unless an earlier one is set: the pass runs from the alarm, never inline at the wake that found keys. */
  readonly wakeAt: (at: number) => void;
  /** Whether a turn or a run works now: the pass waits until none does. */
  readonly busy: () => boolean;
  /** Notes were archived: the pages, the brief and the feed no longer use them. */
  readonly wrote?: () => void;
  readonly log?: Log;
  readonly failed: (error: unknown) => void;
}

/** What a pass counted: numbers alone. */
export interface OwnStateCleaned {
  readonly mode: "dry" | "apply";
  readonly looked: number;
  readonly sent: number;
  readonly own: number;
  readonly archived: number;
  readonly stale: number;
  readonly steered: number;
  readonly unread: number;
  /** Notes asked again in a smaller group after a steered or unread answer. */
  readonly again: number;
  readonly calls: number;
  readonly costUsd: number;
  /** Whether the pass reached the oldest note. */
  readonly finished: boolean;
  /** Whether the pass is cut short and has work left that a later try can do: not when it has no leave to read (remembering off) or no model. */
  readonly retry: boolean;
}

type Counts = { -readonly [K in keyof Omit<OwnStateCleaned, "mode" | "finished" | "retry">]: OwnStateCleaned[K] };

/** The next stretch: what the model is asked about, the version of each note at the time, how many notes it went over, and where the next stretch starts. */
interface Page {
  readonly asks: OwnStateAsk[];
  readonly versions: Map<number, number>;
  readonly passed: number;
  readonly last: number | undefined;
}

/** A note the pass may look at: Sylo's own, kept, plain, not pinned, short enough to be read whole. */
export function cleanable(note: Note, leaveOut: readonly string[] = []): boolean {
  return (
    note.by === "sylo" &&
    note.faded !== true &&
    note.sensitive !== true &&
    note.importanceBy !== "you" &&
    fitsTheCall(note.text) &&
    !leftOutBy(leaveOut, [note.text, note.topic, note.key, note.value, ...(note.about ?? []).map((subject) => subject.name)])
  );
}

/** What two answers settle of `asks`: the notes both confirm, and those one or both left unread or came in a batch the notes steered. */
function settled(asks: readonly OwnStateAsk[], first: OwnStateRead, second: OwnStateRead): { confirmed: number[]; unsettled: OwnStateAsk[] } {
  const confirmed: number[] = [];
  const unsettled: OwnStateAsk[] = [];
  for (const ask of asks) {
    const one = first.steered ? undefined : first.own.get(ask.n);
    const other = second.steered ? undefined : second.own.get(ask.n);
    if (one === undefined || other === undefined) {
      unsettled.push(ask);
    } else if (one && other) {
      confirmed.push(ask.n);
    }
  }
  return { confirmed, unsettled };
}

/**
 * The groups to ask the unsettled notes of a batch of `was` in: just those when fewer are left (they were not what steered it); half and half when all are,
 * so that a note that steers does not steer the others again.
 */
function askAgain(unsettled: readonly OwnStateAsk[], was: number): OwnStateAsk[][] {
  if (unsettled.length === 0) {
    return [];
  }
  const half = Math.ceil(was / 2);
  return unsettled.length === was && was > 1 ? [unsettled.slice(0, half), unsettled.slice(half)] : [[...unsettled]];
}

/** The log's numbers for what the pass needs to start. */
function flags(here: { running: boolean; ready: boolean; model: boolean }): { running: number; ready: number; model: number } {
  return { running: here.running ? 1 : 0, ready: here.ready ? 1 : 0, model: here.model ? 1 : 0 };
}

export class OwnStateCleanup {
  readonly #host: OwnStateCleanupHost;
  readonly #log: Log;
  #running = false;
  /** `dry` counts once while the object lives, so a flag left set does not spend its calls at every wake. */
  #dried = false;

  constructor(host: OwnStateCleanupHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Whether a pass is going now: the object keeps its keys until it ends. */
  get running(): boolean {
    return this.#running;
  }

  /**
   * At a wake with keys: sets the alarm for the pass, and nothing when `mode` is not one of the two or `apply` finished. While a pass is due it says, as numbers
   * alone, why it did or did not set the alarm (`ready`: the store can be read, `model`: a model is configured), so a pass that never starts can be told from one
   * that starts and finds nothing.
   */
  wake(mode: "dry" | "apply" | undefined): void {
    if (mode === undefined || !this.#due(mode)) {
      return;
    }
    const here = this.#here();
    if (here.ready && here.model) {
      this.#host.wakeAt(Date.now());
    }
    this.#log("memory.own_state_cleanup", { outcome: "woke", ...flags(here) });
  }

  /** What the pass needs to start, as it is now. */
  #here(): { running: boolean; ready: boolean; model: boolean } {
    return { running: this.#running, ready: this.#host.ready(), model: this.#host.model() !== undefined };
  }

  #due(mode: "dry" | "apply"): boolean {
    return mode === "apply" ? this.#host.kept.get(DONE_KEY) !== this.#host.marker() : !this.#dried;
  }

  /**
   * The alarm: does what `wake` set it for, ahead of the object's other passes. A pass that ends with work left (a turn or a run going, a failed call, the
   * calls of one wake spent) sets the alarm again, as the other one-time passes do; one that has no leave to read or no model waits for the next keys.
   */
  async alarm(mode: "dry" | "apply" | undefined): Promise<void> {
    if (mode === undefined || !this.#due(mode)) {
      return;
    }
    const here = this.#here();
    if (here.running || !here.ready || !here.model) {
      this.#log("memory.own_state_cleanup", { outcome: "skipped", ...flags(here) });
      return;
    }
    if (mode === "dry") {
      this.#dried = true;
    }
    this.#running = true;
    try {
      const done = await this.run(mode);
      this.#log("memory.own_state_cleanup", {
        dry: done.mode === "dry" ? 1 : 0,
        looked: done.looked,
        sent: done.sent,
        own: done.own,
        archived: done.archived,
        stale: done.stale,
        steered: done.steered,
        unread: done.unread,
        again: done.again,
        calls: done.calls,
        finished: done.finished ? 1 : 0,
        cost_micro_usd: microUsd(done.costUsd),
      });
      if (done.mode === "apply" && done.retry) {
        this.#host.wakeAt(Date.now() + CLEANUP_RETRY_MS);
      }
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#log("memory.own_state_cleanup", { outcome: "failed" });
        this.#host.failed(error);
      }
    } finally {
      this.#running = false;
    }
  }

  /** One wake's pass: batches of notes, newest first from where it got to (`dry` always from the newest, and changes nothing). */
  async run(mode: "dry" | "apply"): Promise<OwnStateCleaned> {
    const model = this.#host.model();
    const keeping = await this.#host.keeping();
    // Remembering off, or a setting that can't be read, is no leave to read the person's notes: nothing is asked.
    const allowed = keeping.state === "default" || (keeping.state === "set" && keeping.keeping.remember);
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const counts: Counts = { looked: 0, sent: 0, own: 0, archived: 0, stale: 0, steered: 0, unread: 0, again: 0, calls: 0, costUsd: 0 };
    let before = mode === "apply" ? this.#resumeAt() : undefined;
    let failed = 0;
    let finished = false;
    while (allowed && model !== undefined && counts.calls < CLEANUP_CALLS_PER_WAKE && failed < MAX_FAILED_CALLS && !this.#host.busy()) {
      const page = await this.#host.serialize(() => this.#page(before, leaveOut));
      counts.looked += page.passed;
      if (page.asks.length > 0 && !(await this.#judge(mode, model, page, counts))) {
        failed += 1;
        continue;
      }
      failed = 0;
      before = page.last;
      this.#remember(mode, before);
      if (before === undefined) {
        finished = true;
        break;
      }
    }
    if (mode === "apply" && finished) {
      this.#host.kept.put(DONE_KEY, this.#host.marker());
      this.#host.kept.put(NEXT_KEY, undefined);
    }
    return { mode, ...counts, finished, retry: mode === "apply" && !finished && allowed && model !== undefined };
  }

  /** One stretch asked, answered and (in `apply`) written; false when the model gave no answer, so the stretch is tried again. */
  async #judge(mode: "dry" | "apply", model: LabelModel, page: Page, counts: Counts): Promise<boolean> {
    counts.sent += page.asks.length;
    return this.#settle(mode, model, page, page.asks, counts, { left: AGAIN_CALLS_PER_BATCH });
  }

  /**
   * `asks` asked twice, the second time in the other order, and a note is Sylo's own state only when both answers confirm it: an archive is reversible but a
   * note the person wrote of their life is never to be archived on one call's slip. A note a steered or an unread answer left unsettled is asked again in a
   * smaller group while the batch has calls left for it; what is still unsettled after that stays as it is.
   */
  async #settle(mode: "dry" | "apply", model: LabelModel, page: Page, asks: readonly OwnStateAsk[], counts: Counts, spend: Spend): Promise<boolean> {
    const first = await this.#ask(model, asks, counts);
    const second = first === undefined ? undefined : await this.#ask(model, [...asks].reverse(), counts);
    if (first === undefined || second === undefined) {
      return false;
    }
    const { confirmed, unsettled } = settled(asks, first, second);
    counts.own += confirmed.length;
    if (mode === "apply" && confirmed.length > 0) {
      await this.#archiveAll(confirmed, page, counts);
    }
    for (const group of askAgain(unsettled, asks.length)) {
      if (group.length === asks.length && asks.length === 1) {
        counts.unread += 1; // a lone note is not asked a third time
      } else if (spend.left < 2) {
        counts.unread += group.length;
      } else {
        spend.left -= 2;
        counts.again += group.length;
        if (!(await this.#settle(mode, model, page, group, counts, spend))) {
          return false;
        }
      }
    }
    return true;
  }

  async #archiveAll(confirmed: readonly number[], page: Page, counts: Counts): Promise<void> {
    const archived = await this.#archive(confirmed, page.versions, counts);
    counts.archived += archived;
    if (archived > 0) {
      this.#host.wrote?.();
    }
  }

  /** One call over `asks`: what the model answered of each, and whether the batch stands; undefined when it gave no answer. */
  async #ask(model: LabelModel, asks: readonly OwnStateAsk[], counts: Counts): Promise<OwnStateRead | undefined> {
    const answer = await this.#call(model, asks, counts);
    if (answer === undefined) {
      return undefined;
    }
    const read = readOwnStateAnswer(
      answer,
      asks.map((ask) => ask.n),
      true,
    );
    counts.steered += read.steered ? 1 : 0;
    return read;
  }

  /** Where `apply` left off: the lowest id it has passed (it goes from the newest down), none at the start or after a finished pass. */
  #resumeAt(): number | undefined {
    const held: unknown = this.#host.kept.get(NEXT_KEY);
    return typeof held === "object" &&
      held !== null &&
      (held as { marker?: unknown }).marker === this.#host.marker() &&
      Number.isSafeInteger((held as { before?: unknown }).before)
      ? ((held as { before: number }).before as number)
      : undefined;
  }

  #remember(mode: "dry" | "apply", before: number | undefined): void {
    if (mode === "apply" && before !== undefined) {
      this.#host.kept.put(NEXT_KEY, { marker: this.#host.marker(), before });
    }
  }

  /**
   * In one step: the next stretch of notes below `before` (newest first): up to `OWN_STATE_BATCH` to ask about, each with the version it was read at,
   * `passed` how many notes the stretch went over, and `last` the lowest id it covers, undefined when the notes are all passed.
   */
  async #page(before: number | undefined, leaveOut: readonly string[]): Promise<Page> {
    const asks: OwnStateAsk[] = [];
    const versions = new Map<number, number>();
    let passed = 0;
    let lowest: number | undefined;
    const limit = Math.min(MAX_NOTES, PAGE_NOTES);
    const notes = [...(await this.#host.notes.list({ limit, ...(before === undefined ? {} : { before }) }))].sort((one, other) => other.id - one.id);
    for (const note of notes) {
      if (asks.length >= OWN_STATE_BATCH) {
        break;
      }
      lowest = note.id;
      passed += 1;
      if (cleanable(note, leaveOut)) {
        asks.push({ n: note.id, text: note.text });
        versions.set(note.id, note.version);
      }
    }
    // More are left when this stretch stopped short of the notes it read, or read as many as it could.
    return { asks, versions, passed, last: passed < notes.length || notes.length >= limit ? lowest : undefined };
  }

  /** The call, outside any step, cut off after `CALL_MS`; the answer's text, or none. */
  async #call(model: LabelModel, asks: readonly OwnStateAsk[], counts: Counts): Promise<string | undefined> {
    const request = ownStateRequest(asks, undefined, true);
    const signal = AbortSignal.timeout(CALL_MS);
    counts.calls += 1;
    try {
      const answer = await untilAborted(model({ ...request, signal }), signal);
      counts.costUsd += Number.isFinite(answer.costUsd) && answer.costUsd > 0 ? answer.costUsd : 0;
      return answer.text;
    } catch (error) {
      if (!signal.aborted) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /** Each confirmed note, archived in one step as your Sylo's change at the version it was read at; a note changed meanwhile is left as it is. */
  async #archive(ids: readonly number[], versions: ReadonlyMap<number, number>, counts: Counts): Promise<number> {
    return this.#host.step(async (notes) => {
      let archived = 0;
      for (const id of ids) {
        const version = versions.get(id);
        if (version === undefined) {
          continue;
        }
        const edit = await notes.edit(id, version, { faded: true }, Date.now(), "sylo");
        if (edit.outcome === "done" && edit.was !== undefined) {
          archived += 1;
        } else {
          counts.stale += 1;
        }
      }
      return archived;
    });
  }
}
