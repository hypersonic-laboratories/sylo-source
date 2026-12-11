// The model calls of the Journal's items and summaries, and the room they have in a day (client protocol, rule 1050): one call each with the fixed
// instruction and the fenced record, no tools; an answer that was cut off or does not read is asked once more with three times the room; a call that gives no
// answer settles nothing and counts against the unit or period's tries for the day. The count of calls and dollars is kept in the object's storage so
// an eviction doesn't forget it; what is logged is a kind, a cost and a code, never a word.
import { askReadable } from "@sylo/loop/ask-readable";
import { type ItemsRequest, MAX_CALL_TOKENS, RETRY_TOKEN_FACTOR } from "@sylo/loop/journal-items";
import { ITEM_CALLS_A_DAY, ITEM_USD_A_DAY, type ItemsHost, ROLL_CALL_USD, ROLL_CALLS_A_DAY, ROLL_USD_A_DAY, TRIES_A_DAY } from "./journal-items-host.ts";
import { type Log, microUsd } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";

const BUDGET_KEY = "journal.items.day";
/** The calls that began and had not ended when the object was last seen: ids and times, no word. */
const FLIGHT_KEY = "journal.items.flight";

/**
 * What a call that was in flight when the object was reset is booked at: its cost never came back, and the provider charged it. A call of a busy day's pass
 * costs about three cents (`ROLL_CALL_USD`); a unit's call about a thirtieth of a cent.
 */
const LOST_USD = { unit: 0.002, roll: ROLL_CALL_USD } as const;

/** A call given up on because the keys went while it was out (`ItemsModel.abort`): what it was asked from must not be written, and no try of the unit or period is spent. */
export class JournalCallAborted extends Error {
  constructor() {
    super("a journal call was given up on");
    this.name = "JournalCallAborted";
  }
}

interface Flight {
  readonly id: string;
  readonly kind: CallKind;
  readonly at: number;
}

/** The two kinds of call: a unit's items, and a day, week, month or year (summaries and the day pass). */
export type CallKind = "unit" | "roll";

interface Budget {
  day: string;
  itemCalls: number;
  itemUsd: number;
  rollCalls: number;
  rollUsd: number;
  /** Tries of a period or unit that gave no answer, by key, today. */
  tries: Record<string, number>;
}

type Marks = Pick<ItemsHost, "kv" | "now" | "dayOf" | "model" | "failed" | "keepsCodes">;

export class ItemsModel {
  readonly #host: Marks;
  readonly #log: Log;
  /** The calls this object began and has not seen end: any other flight in storage belongs to an object that was reset. */
  readonly #live = new Set<string>();
  #flights = 0;
  /** Moves each time the calls in flight are given up on: a call that began before it is never used, whatever it comes back with. */
  #generation = 0;
  #controller = new AbortController();

  constructor(host: Marks, log: Log) {
    this.#host = host;
    this.#log = log;
  }

  /**
   * Gives up on every call in flight (the keys went): each is cut off where the model route can be, and whatever it comes back with is thrown away, as
   * `JournalCallAborted`, so words read with keys that are gone are not held in a call until it returns and are never written.
   */
  abort(): void {
    this.#generation += 1;
    this.#controller.abort();
    this.#controller = new AbortController();
  }

  /** Whether today still has room for a call of that kind. */
  async room(kind: CallKind): Promise<boolean> {
    const budget = await this.#budget();
    return kind === "unit"
      ? budget.itemCalls < ITEM_CALLS_A_DAY && budget.itemUsd < ITEM_USD_A_DAY
      : budget.rollCalls < ROLL_CALLS_A_DAY && budget.rollUsd < ROLL_USD_A_DAY;
  }

  /**
   * Whether a day's pass of `calls` calls (its pieces, and the merge that joins them) may start: it needs the day's room for all of it, at what a call of a pass
   * costs, or the day's room untouched, which a first pass takes whole however long the day. A pass that starts is paid to its end (`ask`'s `admitted`): refused
   * its merge after paying its pieces, a long day would pay them again tomorrow, and the day behind it would wait on it for good.
   */
  async admits(calls: number): Promise<boolean> {
    const budget = await this.#budget();
    if (budget.rollCalls === 0 && budget.rollUsd === 0) {
      return true;
    }
    return budget.rollCalls + calls <= ROLL_CALLS_A_DAY && budget.rollUsd + calls * ROLL_CALL_USD <= ROLL_USD_A_DAY;
  }

  /** How many times `id` was tried today without an answer. */
  async tries(id: string): Promise<number> {
    return (await this.#budget()).tries[id] ?? 0;
  }

  /** One more try of `id` that gave no answer. */
  async failedTry(id: string): Promise<void> {
    await this.#update((budget) => {
      budget.tries[id] = (budget.tries[id] ?? 0) + 1;
    });
  }

  /** Whether `id` may still be tried today. */
  async mayTry(id: string): Promise<boolean> {
    return (await this.tries(id)) < TRIES_A_DAY;
  }

  /**
   * One call, and one more at three times the room when the answer was cut off or did not read. Undefined when today has no room, no model is configured, the
   * call gave no answer, or neither try gave an answer that reads. `id` is the unit or period the call is for: a call the object was reset in the middle of
   * (its answer lost, its cost spent) is booked against it by the next call, as a try with no answer and at what such a call costs, so a reset cannot make the
   * same call over and over unseen. `admitted` is for the calls of a day's pass that `admits` let start: they are asked whatever the room has become.
   */
  async ask<T>(
    request: ItemsRequest,
    tokens: number,
    kind: CallKind,
    parse: (text: string, keepsCodes?: boolean) => T | undefined,
    id?: string,
    admitted?: boolean,
  ): Promise<T | undefined> {
    const model = this.#host.model();
    if (model === undefined) {
      return undefined;
    }
    await this.#lost();
    const started = this.#generation;
    const { signal } = this.#controller;
    if (admitted !== true && !(await this.room(kind))) {
      return undefined;
    }
    // The one retry rule (`askReadable`): a cut answer or one that does not read is asked once more at three times the room; a call that gave nothing
    // (failed, timed out, refused) is not asked again, and the second try is made only while the day has room for it.
    const run = await askReadable({
      call: async (attempt) => {
        const answer = await this.#flight(kind, id, () =>
          this.#call(model, request, Math.min(tokens * (attempt === "again" ? RETRY_TOKEN_FACTOR : 1), MAX_CALL_TOKENS), signal),
        );
        await this.#abandoned(kind, answer, attempt === "again", started);
        return answer;
      },
      read: (answer) => (answer.text === undefined ? undefined : parse(answer.text, this.#host.keepsCodes?.() === true)),
      booked: (answer, attempt) => this.#paid(kind, answer.calls ?? 1, answer.costUsd, attempt === "again"),
      may: async () => admitted === true || (await this.room(kind)),
    });
    if (run.refused) {
      this.#log("model.unreadable", { kind: `journal_${kind}`, provider: run.answer?.provider, retried: run.calls > 1, recovered: run.value !== undefined });
    }
    return run.value;
  }

  // A call given up on while it was out is thrown away, after what it cost is booked.
  async #abandoned(kind: CallKind, answer: LabelAnswer | undefined, retry: boolean, started: number): Promise<void> {
    if (this.#generation === started) {
      return;
    }
    if (answer !== undefined) {
      await this.#paid(kind, answer.calls ?? 1, answer.costUsd, retry);
    }
    throw new JournalCallAborted();
  }

  // A call is marked in storage while it is out and unmarked when it is back, whatever came of it.
  async #flight<T>(kind: CallKind, id: string | undefined, call: () => Promise<T>): Promise<T> {
    this.#flights += 1;
    const key = `${this.#host.now()}:${this.#flights}`;
    this.#live.add(key);
    const flights = this.#kept();
    flights[key] = { id: id ?? "", kind, at: this.#host.now() };
    this.#host.kv.put(FLIGHT_KEY, flights);
    try {
      return await call();
    } finally {
      this.#live.delete(key);
      const left = this.#kept();
      delete left[key];
      this.#host.kv.put(FLIGHT_KEY, left);
    }
  }

  #kept(): Record<string, Flight> {
    const kept = this.#host.kv.get(FLIGHT_KEY);
    return typeof kept === "object" && kept !== null && !Array.isArray(kept) ? { ...(kept as Record<string, Flight>) } : {};
  }

  // The calls marked in storage that this object did not begin: the object was reset while they were out.
  async #lost(): Promise<void> {
    const flights = this.#kept();
    const gone = Object.entries(flights).filter(([key]) => !this.#live.has(key));
    if (gone.length === 0) {
      return;
    }
    for (const [key] of gone) {
      delete flights[key];
    }
    this.#host.kv.put(FLIGHT_KEY, flights);
    for (const [, flight] of gone) {
      await this.#update((budget) => {
        this.#book(budget, flight.kind, 1, LOST_USD[flight.kind]);
        if (flight.id !== "") {
          budget.tries[flight.id] = (budget.tries[flight.id] ?? 0) + 1;
        }
      });
      this.#log("journal.items", { outcome: "lost", kind: flight.kind, cost_micro_usd: microUsd(LOST_USD[flight.kind]) });
    }
  }

  async #call(model: LabelModel, request: ItemsRequest, maxTokens: number, signal: AbortSignal): Promise<LabelAnswer | undefined> {
    try {
      return await model({ ...request, maxTokens, signal });
    } catch (error) {
      if (!signal.aborted) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  async #paid(kind: CallKind, calls: number, costUsd: number, retry: boolean): Promise<void> {
    const cost = Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0;
    await this.#update((budget) => this.#book(budget, kind, calls, cost));
    this.#log("journal.items", { outcome: "call", kind, cost_micro_usd: microUsd(cost), retry });
  }

  #book(budget: Budget, kind: CallKind, calls: number, cost: number): void {
    if (kind === "unit") {
      budget.itemCalls += calls;
      budget.itemUsd += cost;
    } else {
      budget.rollCalls += calls;
      budget.rollUsd += cost;
    }
  }

  // The budget is read and written with nothing awaited between, so two calls ending together (the pieces of a long day) each add theirs.
  async #update(change: (budget: Budget) => void): Promise<void> {
    const today = await this.#host.dayOf(this.#host.now());
    const budget = this.#read(today);
    change(budget);
    this.#host.kv.put(BUDGET_KEY, budget);
  }

  async #budget(): Promise<Budget> {
    return this.#read(await this.#host.dayOf(this.#host.now()));
  }

  #read(today: string): Budget {
    const kept = this.#host.kv.get(BUDGET_KEY);
    const record = typeof kept === "object" && kept !== null ? (kept as Partial<Budget>) : {};
    if (record.day === undefined || today > record.day) {
      return { day: today, itemCalls: 0, itemUsd: 0, rollCalls: 0, rollUsd: 0, tries: {} };
    }
    return {
      day: record.day,
      itemCalls: record.itemCalls ?? 0,
      itemUsd: record.itemUsd ?? 0,
      rollCalls: record.rollCalls ?? 0,
      rollUsd: record.rollUsd ?? 0,
      tries: record.tries ?? {},
    };
  }
}
