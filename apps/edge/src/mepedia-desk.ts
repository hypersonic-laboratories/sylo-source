// The Mepedia desk: the one owner of the pipeline that turns what the person says into pages, and of when it runs (docs/architecture/mepedia.md).
//
//   capture -> filing -> merging -> dreaming -> rebuild queue -> writing -> links -> indexing
//
// Each step is a pass that already exists (the sweep and the imports, the filing step, dreaming, the writer with its queue of pages a rebuild left, the links the
// writer makes, the memory index; merging is the nightly fold of duplicate and outdated facts, one call per subject); the desk calls them in this order, through `step`, and keeps one ledger of what each did: runs, time, spend and how it ended,
// numbers and fixed words alone. `status` reads it back as one report, for the logs and for the screen that says what Sylo keeps. The desk also owns when the
// night's update is due: the next 04:00 in the person's own time zone, or in UTC where no zone is known (pure arithmetic over `Intl`, no clock).

/** The hour of the night the update runs, local time. */
export const NIGHT_HOUR = 4;

/** How far `zone` is ahead of UTC at `at`, in milliseconds. */
function offsetAt(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at);
  const part = (type: string): number => Number(parts.find((each) => each.type === type)?.value ?? 0);
  return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second")) - Math.floor(at / 1000) * 1000;
}

/** The instant of 04:00 on the local calendar day that holds `at` plus `days` days, in `zone`. */
function nightOf(at: number, zone: string, days: number): number {
  const local = at + offsetAt(at, zone);
  const day = new Date(local);
  const wall = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + days, NIGHT_HOUR);
  // The offset at the wall time itself, found twice so a night across a clock change lands on 04:00 and not an hour off.
  const first = wall - offsetAt(wall - offsetAt(at, zone), zone);
  return wall - offsetAt(first, zone);
}

/** How far past 04:00 the night's update may be put off, so that the people of one zone, and of none, do not all ask the provider at the same instant. */
export const NIGHT_SPREAD_MS = 60 * 60_000;

/** A stable offset of `0` up to `NIGHT_SPREAD_MS` for a person, from a hash of `seed` (the object's id): the same person is put off the same time every night. */
export function nightJitterMs(seed: string): number {
  let hash = 2166136261;
  for (let at = 0; at < seed.length; at++) {
    hash = Math.imul(hash ^ seed.charCodeAt(at), 16777619) >>> 0;
  }
  return hash % NIGHT_SPREAD_MS;
}

/** The first 04:00 local, put off by `jitterMs`, strictly after `after`. A zone `Intl` does not know is read as UTC. */
export function nextNight(after: number, zone: string | undefined, jitterMs = 0): number {
  let name = "UTC";
  if (zone !== undefined) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: zone });
      name = zone;
    } catch {
      name = "UTC";
    }
  }
  for (let days = -1; days < 3; days++) {
    const at = nightOf(after, name, days) + jitterMs;
    if (at > after) {
      return at;
    }
  }
  return after + 24 * 60 * 60_000;
}

/** The steps of the pipeline, in the order they run. */
export const MEPEDIA_STEPS = ["capture", "filing", "merging", "dreaming", "rebuild", "writing", "links", "indexing"] as const;
export type MepediaStep = (typeof MEPEDIA_STEPS)[number];

/** How a step ended, as a fixed word: it ran to its end, was held back (a turn works, no keys, nothing to do), or threw. */
export type StepOutcome = "done" | "held" | "failed";

/** What one step did in the day: numbers and a word. */
export interface StepLedger {
  readonly runs: number;
  readonly ms: number;
  readonly costUsd: number;
  readonly lastAt: number;
  readonly lastOutcome: StepOutcome;
}

/** The day's ledger: when it began, and each step's line. */
export interface MepediaLedger {
  readonly since: number;
  readonly steps: Readonly<Partial<Record<MepediaStep, StepLedger>>>;
}

/** What the desk reports: the ledger in pipeline order, how far a rebuild's queue has got, how many cards wait for the person, and when the next night is. */
export interface MepediaStatus {
  readonly since: number;
  readonly steps: readonly ({ readonly step: MepediaStep } & Partial<StepLedger>)[];
  readonly costUsd: number;
  readonly queue?: { readonly done: number; readonly total: number; readonly finished: boolean };
  readonly cards: number;
  readonly nextNight?: number;
}

/** How a step is measured: `spent` reads its running spend, `held` says from its result that it chose not to work. */
export interface StepOptions<T> {
  readonly spent?: () => number;
  readonly held?: (result: T) => boolean;
}

export interface MepediaDeskHost {
  readonly storage: { readonly kv: { get<T>(key: string): T | undefined; put(key: string, value: unknown): void } };
  readonly now: () => number;
  readonly zone?: () => string | undefined;
  readonly jitter?: () => number;
  /** How far a rebuild's queue has got, if one was asked for. */
  readonly queue?: () => { readonly done: number; readonly total: number; readonly finished: boolean } | undefined;
  /** How many cards of the nightly tidy wait for the person. */
  readonly cards?: () => Promise<number>;
  readonly log?: (event: "mepedia.status", fields: Readonly<Record<string, string | number | boolean | undefined>>) => void;
}

const LEDGER_KEY = "mepedia.ledger";
const LEDGER_DAY_MS = 24 * 60 * 60_000;

export class MepediaDesk {
  readonly #host: MepediaDeskHost;

  constructor(host: MepediaDeskHost) {
    this.#host = host;
  }

  /** When the night's update is next due after `after`, in the person's zone and put off by their own jitter. */
  nextNight(after: number): number {
    return nextNight(after, this.#host.zone?.(), this.#host.jitter?.() ?? 0);
  }

  #ledger(): MepediaLedger {
    const held = this.#host.storage.kv.get<MepediaLedger>(LEDGER_KEY);
    const now = this.#host.now();
    if (held !== undefined && typeof held.since === "number" && now - held.since < LEDGER_DAY_MS && typeof held.steps === "object") {
      return held;
    }
    return { since: now, steps: {} };
  }

  /** Books one run of `step`: its time, what it spent and how it ended. */
  record(step: MepediaStep, ran: { readonly ms: number; readonly costUsd: number; readonly outcome: StepOutcome }): void {
    const ledger = this.#ledger();
    const before = ledger.steps[step];
    const line: StepLedger = {
      runs: (before?.runs ?? 0) + 1,
      ms: (before?.ms ?? 0) + Math.max(0, ran.ms),
      costUsd: (before?.costUsd ?? 0) + (Number.isFinite(ran.costUsd) && ran.costUsd > 0 ? ran.costUsd : 0),
      lastAt: this.#host.now(),
      lastOutcome: ran.outcome,
    };
    this.#host.storage.kv.put(LEDGER_KEY, { since: ledger.since, steps: { ...ledger.steps, [step]: line } } satisfies MepediaLedger);
  }

  /**
   * Runs `run` as `step` and books it. `spent` reads the step's running spend (the pass counts it), so the line holds what this run added. A step that throws is
   * booked as failed and the error goes on to the caller, which decides as it always did; `held` is what a step says when it chose not to work.
   */
  async step<T>(step: MepediaStep, run: () => Promise<T>, options: StepOptions<T> = {}): Promise<T> {
    const began = this.#host.now();
    const spentBefore = options.spent?.() ?? 0;
    try {
      const result = await run();
      this.record(step, {
        ms: this.#host.now() - began,
        costUsd: (options.spent?.() ?? 0) - spentBefore,
        outcome: options.held?.(result) === true ? "held" : "done",
      });
      return result;
    } catch (error) {
      this.record(step, { ms: this.#host.now() - began, costUsd: (options.spent?.() ?? 0) - spentBefore, outcome: "failed" });
      throw error;
    }
  }

  /** The one report: each step's line in pipeline order, the day's spend, the rebuild's queue, the cards waiting and the next night. */
  async status(): Promise<MepediaStatus> {
    const ledger = this.#ledger();
    const queue = this.#host.queue?.();
    return {
      since: ledger.since,
      steps: MEPEDIA_STEPS.map((step) => ({ step, ...ledger.steps[step] })),
      costUsd: MEPEDIA_STEPS.reduce((sum, step) => sum + (ledger.steps[step]?.costUsd ?? 0), 0),
      ...(queue === undefined ? {} : { queue }),
      cards: (await this.#host.cards?.()) ?? 0,
      nextNight: this.nextNight(this.#host.now()),
    };
  }

  /**
   * Logs the report as the logs hold it: counts, numbers and fixed words, never a name or a fact. Only when a step of the writing half of the pipeline ran
   * at or after `since` (an alarm that found nothing due says nothing).
   */
  async report(since: number): Promise<void> {
    const status = await this.status();
    if (!status.steps.some((line) => line.step !== "capture" && line.step !== "indexing" && (line.lastAt ?? 0) >= since)) {
      return;
    }
    this.#host.log?.("mepedia.status", {
      cards: status.cards,
      cost_usd: status.costUsd,
      ...(status.queue === undefined ? {} : { queue_done: status.queue.done, queue_total: status.queue.total }),
      ...Object.fromEntries(
        status.steps.flatMap((line) =>
          line.runs === undefined
            ? []
            : [
                [`${line.step}_runs`, line.runs],
                [`${line.step}_ms`, line.ms],
                [`${line.step}_outcome`, line.lastOutcome],
              ],
        ),
      ),
    });
  }
}
