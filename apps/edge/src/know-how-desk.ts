// The twice-a-day reflection (`@sylo/loop/know-how` holds the rules: what is read, the question, the reading of the answer, the checks). Twice a day, while
// this object is awake for it (keys held, no turn or run working), the background model reads the person's own recent chat and the lines already kept, and
// proposes what to add, to confirm and to drop. What survives the checks is written to the one sealed record, which fills the prompt's AGENTS.md and
// TOOLS.md slots (640 tokens at most) and which the person sees and has forgotten (`know-how-wire.ts`).
//
// - Paced: one call a reflection, twice a day (`KNOW_REFLECT_EVERY_MS`). It keeps no day of its own: its model is on the account's guard, which alone bounds
//   it, and a call the guard sends nothing for, as the account's day is used up, ends the run `spent`. The chat read is the latest `KNOW_READ_MESSAGES`
//   messages after the mark the last reflection left.
// - Nothing is believed on the model's word: every line is held to `applyReflection`'s checks first. What the sensitive floor flags is never sent (the
//   message, and your Sylo's reply to it, stay out of the request), nor is a message a sensitive fact rests on or one under a topic the person leaves out.
// - Held, not failed, while a turn or a run works, with no keys or no model, or while Remember is off; what is left waits for the next alarm. No keys,
//   no reflection: nothing about the person is read while this object sleeps, and nothing but numbers is kept outside the sealed record.
//
// Nothing here keeps or logs a word of the chat, a line or the model's answer: the log holds counts, durations and spend.

import { estimatedInputUsd } from "@sylo/loop/extract";
import { applyReflection, KNOW_READ_MESSAGES, KNOW_REFLECT_EVERY_MS, type KnowHowStore, knowRequest, readKnowAnswer, reflectWindow } from "@sylo/loop/know-how";
import { chatWords, type KeepingRead, type TranscriptStore } from "@sylo/loop/store";
import type { KnowHowRecord } from "@sylo/protocol/client/know-how";
import { estimateTokens } from "@sylo/protocol/tokens";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import { daySpent, type LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** The longest a call is waited for. */
const CALL_MS = 60_000;
/** How long a reflection that was held (busy, spent, Remember off, a failed call) waits for its next try. */
export const KNOW_RETRY_MS = 30 * 60_000;
/** How many calls in a row may fail on the same stretch of chat before it is passed over. */
const MAX_FAILED_TRIES = 3;

/** When the last reflection ended: a number, kept beside the object's other numbers. */
const STATE_KEY = "knowhow.state";
/** How many calls in a row failed on the stretch it is at. */
const FAILS_KEY = "knowhow.fails";

/** Why a run ended, for the log. */
export type KnowEnded = "done" | "thin" | "nomodel" | "locked" | "busy" | "off" | "spent" | "failed" | "unavailable";

export interface KnowHowHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly knowHow: KnowHowStore;
  readonly transcript: Pick<TranscriptStore, "latest">;
  /** The seqs of the person's messages that a sensitive fact rests on, and the lower-cased quotes it was kept by; undefined where it can't be known. */
  readonly hidden: () => Promise<{ readonly seqs: ReadonlySet<number>; readonly quotes: readonly string[] } | undefined>;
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
  /** What was learned changed: AGENTS.md and TOOLS.md are made again. */
  readonly learned: () => void;
  /** Something failed that the person can't see, for the error tracker: what it throws holds nothing of the chat. */
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
}

interface Counts {
  calls: number;
  costUsd: number;
  read: number;
  shown: number;
  added: number;
  confirmed: number;
  dropped: number;
  stale: number;
  evicted: number;
  refused: number;
}

export class KnowHowDesk {
  readonly #host: KnowHowHost;
  readonly #log: Log;
  #running: Promise<void> | undefined;

  constructor(host: KnowHowHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Whether a run is going now. */
  get running(): boolean {
    return this.#running !== undefined;
  }

  /** When the next reflection is due: twelve hours after the last one ended, or now when none has. */
  #due(): number {
    const last = this.#last();
    return last === undefined ? this.#host.now() : last + KNOW_REFLECT_EVERY_MS;
  }

  /** Sets the alarm for the next reflection, once keys are held: at start, once keys come and when Remember is turned on. Nothing when no model is configured. */
  wake(): void {
    if (this.#host.ready() && this.#host.model() !== undefined) {
      this.#host.wakeAt(Math.max(this.#host.now(), this.#due()));
    }
  }

  /** The person's setting changed: a reflection held because Remember was off goes on once it is on. */
  keepingChanged(): void {
    this.wake();
  }

  /** The keys went: nothing is held here but numbers. */
  forget(): void {}

  /** The alarm fired: the reflection goes on if it is due. Never fails its caller. */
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
    const running = this.#run().finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  async #run(): Promise<void> {
    const started = this.#host.now();
    const counts: Counts = { calls: 0, costUsd: 0, read: 0, shown: 0, added: 0, confirmed: 0, dropped: 0, stale: 0, evicted: 0, refused: 0 };
    let ended: KnowEnded;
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
    this.#log("know_how.reflect", {
      outcome: ended,
      calls: counts.calls,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      read: counts.read,
      shown: counts.shown,
      added: counts.added,
      confirmed: counts.confirmed,
      dropped: counts.dropped,
      stale: counts.stale,
      evicted: counts.evicted,
      refused: counts.refused,
      duration_ms: this.#host.now() - started,
    });
  }

  /** What is due after a run: the next reflection when it ended, a later try when it was held, the next keys when it is locked. */
  #settle(ended: KnowEnded): void {
    switch (ended) {
      case "done":
      case "thin":
        this.#put(this.#host.now());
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
        this.#host.wakeAt(this.#host.now() + KNOW_RETRY_MS);
        return;
    }
  }

  async #pass(counts: Counts): Promise<KnowEnded> {
    const model = this.#host.model();
    if (model === undefined) {
      return "nomodel";
    }
    if (this.#host.busy()) {
      return "busy";
    }
    const read = await this.#host.serialize(() => this.#read(counts));
    if (typeof read === "string") {
      return read;
    }
    const request = knowRequest(read.record, read.window, new Date(this.#host.now()).toISOString().slice(0, 10), read.leaveOut);
    if (request === undefined) {
      // Too little of the person's own words to learn from: the mark stays, so the next reflection reads these messages and the new ones together.
      return "thin";
    }
    const answered = await this.#call(model, request, counts);
    if (answered === "spent") {
      return "spent";
    }
    if (answered === undefined) {
      return this.#giveUp() ? this.#advance(read, undefined, counts) : "failed";
    }
    this.#host.storage.kv.delete(FAILS_KEY);
    return this.#advance(read, readKnowAnswer(answered), counts);
  }

  /** The setting, the record and the chat after its mark, read together, and the slice of it the call may be shown. */
  async #read(counts: Counts): Promise<"off" | "unavailable" | "done" | Read> {
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return "unavailable";
    }
    if (keeping.state === "set" && !keeping.keeping.remember) {
      return "off";
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const hidden = await this.#host.hidden();
    if (hidden === undefined) {
      return "unavailable";
    }
    const record = (await this.#host.knowHow.get()) ?? undefined;
    const base = record ?? { v: 1 as const, next: 1, lines: [], forgot: [], cursor: 0 };
    const messages = await this.#host.transcript.latest(base.cursor, KNOW_READ_MESSAGES);
    counts.read = messages.length;
    if (messages.length === 0) {
      return "done";
    }
    const seqs = new Set([...hidden.seqs, ...messages.filter((message) => quoted(chatWords(message) ?? "", hidden.quotes)).map((message) => message.seq)]);
    const window = reflectWindow(messages, leaveOut, seqs);
    counts.shown = window.length;
    return { record: base, leaveOut, window, newest: Math.max(...messages.map((message) => message.seq)) };
  }

  /**
   * The answer checked and written in one step, and the mark moved past the chat it was made from. A call that gave no answer, or one that can't be read,
   * moves it too. The person's setting is read again here: a call can take a minute, and Remember turned off or a topic left out meanwhile holds back what
   * it brought (the mark still moves, so that chat is not read for them again).
   */
  async #advance(read: Read, answer: ReturnType<typeof readKnowAnswer>, counts: Counts): Promise<KnowEnded> {
    const keeping = answer === undefined ? undefined : await this.#host.keeping();
    const allowed = keeping?.state === "set" ? keeping.keeping.remember : keeping?.state !== "unavailable";
    const leaveOut = keeping?.state === "set" ? keeping.keeping.leaveOut : read.leaveOut;
    await this.#host.serialize(async () => {
      const now = this.#host.now();
      await this.#host.knowHow.update((current) => {
        if (answer === undefined || !allowed) {
          return { ...current, cursor: Math.max(current.cursor, read.newest) };
        }
        const result = applyReflection(current, answer, read.window, leaveOut, read.newest, now);
        counts.added = result.added;
        counts.confirmed = result.confirmed;
        counts.dropped = result.dropped;
        counts.stale = result.stale;
        counts.evicted = result.evicted;
        counts.refused = (Object.values(result.refused) as number[]).reduce((sum, each) => sum + each, 0);
        return result.record;
      });
    });
    if (counts.added + counts.dropped + counts.stale + counts.evicted + counts.confirmed > 0) {
      this.#host.learned();
    }
    return "done";
  }

  /** A stretch the model did not answer: tried again on the next run, and passed over after `MAX_FAILED_TRIES`. */
  #giveUp(): boolean {
    const tries = this.#failedTries() + 1;
    if (tries < MAX_FAILED_TRIES) {
      this.#host.storage.kv.put(FAILS_KEY, tries);
      return false;
    }
    this.#host.storage.kv.delete(FAILS_KEY);
    return true;
  }

  /**
   * The call, outside any step, cut off after `CALL_MS`; the account's guard books what it cost. The answer's text, or none; "spent" where the guard sent
   * nothing, as the account's day is used up.
   */
  async #call(
    model: LabelModel,
    request: { readonly system: string; readonly user: string; readonly maxTokens: number },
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

  #failedTries(): number {
    const held: unknown = this.#host.storage.kv.get(FAILS_KEY);
    return typeof held === "number" && Number.isSafeInteger(held) && held >= 0 ? held : 0;
  }

  #last(): number | undefined {
    const held: unknown = this.#host.storage.kv.get(STATE_KEY);
    return typeof held === "number" && Number.isFinite(held) ? held : undefined;
  }

  #put(at: number): void {
    this.#host.storage.kv.put(STATE_KEY, at);
  }
}

/** What a run reads before it asks: the record as it stands, what the person leaves out, the slice shown and the seq of the newest message read. */
interface Read {
  readonly record: KnowHowRecord;
  readonly leaveOut: readonly string[];
  readonly window: ReturnType<typeof reflectWindow>;
  readonly newest: number;
}

/** Whether the words hold a quote a sensitive fact was kept by, whatever the spacing, line breaks or case. */
function quoted(text: string, quotes: readonly string[]): boolean {
  const flat = text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
  return quotes.some((quote) => flat.includes(quote.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim()));
}
