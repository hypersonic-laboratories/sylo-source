// What a background pass of a Sylo object may spend in one event, and what it remembers of the units that made nothing. A pass checks `over()` between units of
// work (a day, a thread, a page, a batch) and stops when it is true; the alarm's `pass()` wrapper refuses to start a pass once the event's budget is spent.
// Counts, times and ids only.

/**
 * The most one pass, or one event of the alarm, may spend: records opened and rows read. Time is measured and logged but not capped: the Workers clock moves
 * with I/O (a model call, an embed, a wait on the queue) and stands still while code runs, so it says nothing of CPU.
 */
export interface BudgetLimits {
  readonly opens: number;
  readonly rows: number;
}

/** One pass: about a tenth of a second of opens, so a queued frame waits for it no longer than a few hundred milliseconds. */
export const PASS_LIMITS: BudgetLimits = Object.freeze({ opens: 500, rows: 20_000 });
/** All the passes of one alarm event together. */
export const ALARM_LIMITS: BudgetLimits = Object.freeze({ opens: 1_500, rows: 60_000 });

/** What the budget counts from: the object's cost meter. */
export interface Counted {
  readonly opens: number;
  readonly rows: number;
}

export interface Spent {
  readonly opens: number;
  readonly rows: number;
  readonly ms: number;
}

export class PassBudget {
  readonly #meter: Counted;
  readonly #limits: BudgetLimits;
  readonly #clock: () => number;
  readonly #parent: PassBudget | undefined;
  readonly #began: { readonly opens: number; readonly rows: number; readonly at: number };

  constructor(meter: Counted, limits: BudgetLimits, clock: () => number = () => performance.now(), parent?: PassBudget) {
    this.#meter = meter;
    this.#limits = limits;
    this.#clock = clock;
    this.#parent = parent;
    this.#began = { opens: meter.opens, rows: meter.rows, at: clock() };
  }

  /** What has been spent since the budget began. */
  spent(): Spent {
    return { opens: this.#meter.opens - this.#began.opens, rows: this.#meter.rows - this.#began.rows, ms: this.#clock() - this.#began.at };
  }

  /** Whether a limit is reached, or the event's budget this one is part of is. */
  over(): boolean {
    const spent = this.spent();
    return spent.opens >= this.#limits.opens || spent.rows >= this.#limits.rows || this.#parent?.over() === true;
  }

  /** The budget of one pass of the event: its own limits from now, and over as soon as the event's is. */
  forPass(limits: BudgetLimits = PASS_LIMITS): PassBudget {
    return new PassBudget(this.#meter, limits, this.#clock, this);
  }
}

/** The storage a backoff keeps its rows in. */
export interface BackoffKv {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

export const BACKOFF_FIRST_MS = 60 * 60_000;
export const BACKOFF_MAX_MS = 24 * 60 * 60_000;
const BACKOFF_KEPT = 600;

interface Line {
  readonly fails: number;
  readonly until: number;
}

/**
 * Units (a period, a thread, a page) that made nothing, by id: how often in a row, and when they are read again: an hour, doubling to a day. Kept in the
 * object's storage under one key, so a reset or a deploy does not start the reads again. Ids are the ones the units already have in the clear; only counts
 * and times are written.
 */
export class Backoff {
  readonly #kv: BackoffKv;
  readonly #key: string;
  readonly #now: () => number;

  constructor(kv: BackoffKv, key: string, now: () => number) {
    this.#kv = kv;
    this.#key = key;
    this.#now = now;
  }

  #read(): Map<string, Line> {
    const held = this.#kv.get(this.#key);
    const out = new Map<string, Line>();
    if (held !== null && typeof held === "object" && !Array.isArray(held)) {
      for (const [id, each] of Object.entries(held as Record<string, unknown>)) {
        const line = each as { readonly fails?: unknown; readonly until?: unknown } | null;
        if (typeof line?.fails === "number" && typeof line.until === "number") {
          out.set(id, { fails: line.fails, until: line.until });
        }
      }
    }
    return out;
  }

  #write(lines: ReadonlyMap<string, Line>): void {
    const live = [...lines].filter(([, line]) => line.until > this.#now() - BACKOFF_MAX_MS).slice(-BACKOFF_KEPT);
    this.#kv.put(this.#key, Object.fromEntries(live));
  }

  /** When `id` may be read again, or undefined when it is not waiting. */
  until(id: string): number | undefined {
    const line = this.#read().get(id);
    return line !== undefined && line.until > this.#now() ? line.until : undefined;
  }

  /** `id` made nothing: it waits longer than it did. Says how many times in a row. */
  failed(id: string): number {
    const lines = this.#read();
    const fails = (lines.get(id)?.fails ?? 0) + 1;
    lines.set(id, { fails, until: this.#now() + Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** (fails - 1)) });
    this.#write(lines);
    return fails;
  }

  /** `id` made something, or its input changed: it waits for nothing. */
  reset(ids: readonly string[]): void {
    const lines = this.#read();
    if (ids.some((id) => lines.delete(id))) {
      this.#write(lines);
    }
  }
}

/** Lets the frames queued on the object be delivered before a pass goes on to its next unit. */
export const yieldToFrames = (): Promise<void> => new Promise<void>((done) => setTimeout(done, 0));
