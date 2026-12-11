// The steps of a Sylo object's alarm, each held to a time budget, so the alarm itself always ends inside the runtime's wall limit: an alarm
// still running at 900 s is ended by the runtime, which resets the object, its connections and what it holds in memory with it.
import { errorName, type Log } from "./log.ts";

/**
 * How one step went: it ended, ran past its budget and was left running, gave way to the person's work and was left running, or was not
 * started beside the run of it an earlier alarm left.
 */
export type StepOutcome = "ended" | "overran" | "gave_way" | "skipped";

export interface AlarmStepsParts {
  readonly log: Log;
  readonly now: () => number;
  /** A step left running this long is taken for lost, and started again rather than skipped. */
  readonly lostMs: number;
  /** A step an alarm left running has ended, however it did. */
  readonly endedLate?: (name: string) => void;
}

export interface StepOptions {
  /** Started even while an earlier alarm's run of it goes on: for a step made to run beside itself (the drive). */
  readonly besideItself?: boolean;
  /** Settles when the person's own work comes due: the step is left running then, as one past its budget is, and the alarm goes on. */
  readonly giveWay?: Promise<void>;
}

/**
 * Runs the alarm's steps, each for at most its budget. A step past its budget is left to end on its own (nothing can cancel a promise) and the
 * alarm goes on; it is logged with its name then, and again when it ends. Until it has, the next alarm skips that step rather than run it twice
 * beside itself, unless it has run so long it is taken for lost. Names and durations are all that is logged.
 */
export class AlarmSteps {
  readonly #parts: AlarmStepsParts;
  /** The steps an alarm left running, and since when they run. */
  readonly #left = new Map<string, number>();
  /** Of those, the steps left running because they gave way to the person's work. */
  readonly #gaveWay = new Set<string>();
  /** Every step's work still running, this alarm's or one an earlier alarm left, settled however it ends. */
  readonly #running = new Set<Promise<void>>();

  constructor(parts: AlarmStepsParts) {
    this.#parts = parts;
  }

  /** Whether any step an alarm left running is still running. */
  get leftRunning(): boolean {
    return this.#left.size > 0;
  }

  /** Whether a pass (a step named `pass:...`) an earlier alarm left running still runs, and has not run so long it is taken for lost. */
  get passRunning(): boolean {
    const { now, lostMs } = this.#parts;
    for (const [name, since] of this.#left) {
      if (name.startsWith("pass:") && now() - since < lostMs) {
        return true;
      }
    }
    return false;
  }

  /**
   * Whether a step that gave way to the person's work still runs, and has not run so long it is taken for lost: while one does, the work it
   * gave way to counts as not yet started. A step that hangs past the limit, or one that ends or is run afresh, stops counting, so a pass that
   * never settles can't hold the others back for good.
   */
  get gaveWayRunning(): boolean {
    const { now, lostMs } = this.#parts;
    for (const name of this.#gaveWay) {
      const since = this.#left.get(name);
      if (since === undefined || now() - since >= lostMs) {
        this.#gaveWay.delete(name);
      }
    }
    return this.#gaveWay.size > 0;
  }

  /**
   * Whether every step's work still running has ended within `ms`: what a hand-over waits for before it reads the storage, so no step begun before
   * it writes after. True at once when none runs.
   */
  async ended(ms: number): Promise<boolean> {
    if (this.#running.size === 0) {
      return true;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const spent = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, ms));
    });
    const all = (async () => {
      while (this.#running.size > 0) {
        await Promise.all(this.#running);
      }
      return true as const;
    })();
    try {
      return await Promise.race([all, spent]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Runs `work` as the step `name` for at most `budgetMs`: `ended` once it has (its failure rejects, as its own would), `overran` once the budget
   * is spent first, `skipped` when an earlier alarm's run of it still goes on.
   */
  async run(name: string, budgetMs: number, work: () => Promise<void>, options: StepOptions = {}): Promise<StepOutcome> {
    const { log, now, lostMs } = this.#parts;
    const since = this.#left.get(name);
    if (since !== undefined && options.besideItself !== true && now() - since < lostMs) {
      log("alarm.step_skipped", { step: name, ms: now() - since });
      return "skipped";
    }
    const started = now();
    // A run of it begun here is the step now, whatever became of the one that gave way before.
    this.#gaveWay.delete(name);
    let running: Promise<void>;
    try {
      running = work();
    } catch (error) {
      running = Promise.reject(error);
    }
    const settled = running.then(
      () => undefined,
      () => undefined,
    );
    this.#running.add(settled);
    void settled.then(() => this.#running.delete(settled));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const spent = new Promise<"overran">((resolve) => {
      timer = setTimeout(() => resolve("overran"), Math.max(0, budgetMs));
    });
    const waiting: Promise<StepOutcome>[] = [running.then(() => "ended" as const), spent];
    if (options.giveWay !== undefined) {
      waiting.push(options.giveWay.then(() => "gave_way" as const));
    }
    let outcome: StepOutcome;
    try {
      outcome = await Promise.race(waiting);
      if (outcome === "ended") {
        return "ended";
      }
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
    log(outcome === "gave_way" ? "alarm.step_gave_way" : "alarm.step_overran", { step: name, ms: now() - started });
    this.#left.set(name, started);
    if (outcome === "gave_way") {
      this.#gaveWay.add(name);
    }
    running.then(
      () => this.#endedLate(name, started, "ok"),
      (error: unknown) => this.#endedLate(name, started, "failed", error),
    );
    return outcome;
  }

  #endedLate(name: string, started: number, outcome: "ok" | "failed", error?: unknown): void {
    if (this.#left.get(name) === started) {
      this.#left.delete(name);
      this.#gaveWay.delete(name);
    }
    try {
      this.#parts.endedLate?.(name);
    } catch {
      // What the alarm does about it is not the step's.
    }
    this.#parts.log("alarm.step_ended_late", {
      step: name,
      ms: this.#parts.now() - started,
      outcome,
      ...(error === undefined ? {} : { error: errorName(error) }),
    });
  }
}
