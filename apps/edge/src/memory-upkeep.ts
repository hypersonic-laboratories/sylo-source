// The hourly upkeep of lab's memory: one job, at most once an hour, that follows what the person said with the parts that keep
// their notes right (catch-up of what was said in passing, filing, merging, the pages of the people it touched, the brief's about-them lines). It replaces the quiet
// pass's three a day; the night passes stay and carry on from the same checkpoints.
//
// When: at least one unswept message of the person's, or a note written since the last run, two minutes after they went quiet or at the hour mark in a long
// conversation. Never from an alarm outside the window in which paid work may start: a client connected, or the idle tail after the last one left (rule 469).
// What: each part in order, skipped when it has nothing to do. Every call goes through the model layer on the account's guard, which alone bounds what a part
// spends: no part has a cap of its own. This file makes no call itself: the host hands it the parts, their models built on the account's guard.
//
// Kept beside the object, numbers alone: the due time and the last run. The log holds the names of the parts, counts and ms.
import { type Log, logEvent } from "./log.ts";

/** The parts of a run, in the order they run. */
export const UPKEEP_PARTS = ["catchup", "filing", "merge", "relationships", "aboutthem"] as const;
export type UpkeepPart = (typeof UPKEEP_PARTS)[number];

/** The quiet time after the person's last word before a run, and the least time between two runs: they pace the runs, and cap none of the work. */
export const UPKEEP_QUIET_MS = 2 * 60_000;
export const UPKEEP_GAP_MS = 60 * 60_000;

const DUE_KEY = "upkeep.due";
/** When the first message waited for a run: the hour mark in a long conversation counts from here. */
const SINCE_KEY = "upkeep.since";
const LAST_KEY = "upkeep.last";
const NOTED_KEY = "upkeep.noted";
/** When the last client connection closed: a time alone, kept so a restart inside the idle tail still knows the window is open. */
const LEFT_KEY = "upkeep.left";

/** What a part is told when it is asked whether it has work. */
export interface UpkeepSeen {
  /** A note was written since the last run. */
  readonly noted: boolean;
  /** The catch-up of this run wrote what it read: the parts after it have notes to look at. */
  readonly caughtUp: boolean;
}

export interface UpkeepWork {
  /** Whether the part has something to do now; reads only, and makes no call. */
  readonly due: (seen: UpkeepSeen) => Promise<boolean>;
  /** Does it, its models on the account's guard: the account's day ending ends it. */
  readonly run: () => Promise<void>;
}

export interface UpkeepHost {
  readonly log?: Log;
  readonly storage: { readonly kv: Pick<DurableObjectStorage["kv"], "get" | "put" | "delete"> };
  readonly now: () => number;
  /** Whether the hourly upkeep is on for this account: lab's flag, in the nightly mode. */
  readonly on: () => boolean;
  /** Keys held and the object ready. */
  readonly ready: () => boolean;
  /** Whether paid work may start: a client connected, or inside the idle tail after the last one left. */
  readonly window: () => boolean;
  readonly turning: () => boolean;
  readonly wakeAt: (at: number) => void;
  readonly failed: (error: unknown) => void;
  /** The parts there are; a part absent is skipped. */
  readonly parts: Readonly<Partial<Record<UpkeepPart, UpkeepWork>>>;
  /** Whether at least one message of the person's waits past the checkpoint: the trigger's first half. */
  readonly unswept: () => Promise<boolean>;
}

/** How a run ended, for the dev route and the tests. */
export type UpkeepAnswer =
  | { readonly ran: true; readonly parts: readonly UpkeepPart[] }
  | { readonly ran: false; readonly why: "off" | "running" | "away" | "window" | "turn" | "hour" | "nothing" };

export class MemoryUpkeep {
  readonly #host: UpkeepHost;
  readonly #log: Log;
  #running: Promise<UpkeepAnswer> | undefined;

  constructor(host: UpkeepHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  get running(): boolean {
    return this.#running !== undefined;
  }

  /** The last client connection closed: the idle tail (rule 469) counts from now. */
  clientsLeft(): void {
    if (!this.#host.on()) {
      return;
    }
    this.#host.storage.kv.put(LEFT_KEY, this.#host.now());
  }

  /** Whether the last client left less than `tailMs` ago. */
  leftWithin(tailMs: number): boolean {
    const left = this.#time(LEFT_KEY);
    return left !== undefined && this.#host.now() - left < tailMs;
  }

  /** The person said something or a turn ended: a run comes due two minutes after quiet, or at the hour mark, never sooner than an hour after the last. */
  soon(): void {
    if (!this.#host.on()) {
      return;
    }
    const now = this.#host.now();
    const { kv } = this.#host.storage;
    const since = this.#time(SINCE_KEY) ?? now;
    kv.put(SINCE_KEY, since);
    const last = this.#time(LAST_KEY);
    kv.put(DUE_KEY, Math.max(last === undefined ? 0 : last + UPKEEP_GAP_MS, Math.min(now + UPKEEP_QUIET_MS, since + UPKEEP_GAP_MS)));
    this.wake();
  }

  /** A note was written outside a run: the next run has it to look at, and the hour is asked for. */
  noted(): void {
    if (!this.#host.on() || this.#running !== undefined) {
      return;
    }
    this.#host.storage.kv.put(NOTED_KEY, true);
    this.soon();
  }

  /** Sets the alarm for a run due, once keys are held: at start and once keys come. */
  wake(): void {
    const due = this.#time(DUE_KEY);
    if (due !== undefined && this.#host.on() && this.#host.ready()) {
      this.#host.wakeAt(due);
    }
  }

  /** The alarm fired: a run due goes now if the window is open. Never fails its caller. */
  async alarm(): Promise<void> {
    const due = this.#time(DUE_KEY);
    if (due === undefined || !this.#host.on() || !this.#host.ready()) {
      return;
    }
    if (due > this.#host.now()) {
      this.wake();
      return;
    }
    await this.run(false);
  }

  /** One run. `force` (the dev route) skips the trigger, the hour and the window, never the keys or a turn working. Never throws. */
  run(force: boolean): Promise<UpkeepAnswer> {
    if (this.#running !== undefined) {
      return force ? Promise.resolve({ ran: false, why: "running" }) : this.#running;
    }
    const running = this.#guarded(force).finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  async #guarded(force: boolean): Promise<UpkeepAnswer> {
    try {
      const answer = await this.#run(force);
      if (!answer.ran) {
        this.#log("upkeep.skipped", { why: answer.why, forced: force });
      }
      return answer;
    } catch (error) {
      this.#host.failed(error);
      return { ran: false, why: "nothing" };
    }
  }

  async #run(force: boolean): Promise<UpkeepAnswer> {
    const { kv } = this.#host.storage;
    if (!this.#host.on()) {
      return { ran: false, why: "off" };
    }
    if (!this.#host.ready()) {
      return { ran: false, why: "away" };
    }
    if (this.#host.turning()) {
      return this.#later("turn");
    }
    const now = this.#host.now();
    if (!force) {
      if (!this.#host.window()) {
        // Outside the window nothing starts, and nothing is armed: the next connection or message asks again.
        return { ran: false, why: "window" };
      }
      const last = this.#time(LAST_KEY);
      if (last !== undefined && now - last < UPKEEP_GAP_MS) {
        return this.#later("hour");
      }
    }
    const noted = kv.get(NOTED_KEY) === true;
    const swept = await this.#host.unswept();
    if (!force && !noted && !swept) {
      this.#settle();
      return { ran: false, why: "nothing" };
    }
    kv.put(LAST_KEY, now);
    this.#settle();
    return this.#parts(now, noted);
  }

  /** The run's parts, each when it has work, in order; a turn that starts ends the run. */
  async #parts(started: number, noted: boolean): Promise<UpkeepAnswer> {
    const ran: UpkeepPart[] = [];
    this.#log("upkeep.start", { parts: UPKEEP_PARTS.filter((each) => this.#host.parts[each] !== undefined).join(",") });
    let caughtUp = false;
    for (const part of UPKEEP_PARTS) {
      const work = this.#host.parts[part];
      if (work === undefined) {
        continue;
      }
      if (this.#host.turning()) {
        break;
      }
      if (!(await work.due({ noted, caughtUp }))) {
        continue;
      }
      try {
        await work.run();
        ran.push(part);
        caughtUp ||= part === "catchup";
      } catch (error) {
        this.#host.failed(error);
      }
    }
    this.#host.storage.kv.delete(NOTED_KEY);
    this.#log("upkeep.done", { ms: this.#host.now() - started, ran: ran.join(",") });
    return { ran: true, parts: ran };
  }

  /** What is due after a run that did not go: asked again an hour after the last (a turn: two minutes on), where the keys and the window allow. */
  #later(why: "turn" | "hour"): UpkeepAnswer {
    const now = this.#host.now();
    const last = this.#time(LAST_KEY);
    this.#host.storage.kv.put(DUE_KEY, why === "turn" || last === undefined ? now + UPKEEP_QUIET_MS : last + UPKEEP_GAP_MS);
    this.wake();
    return { ran: false, why };
  }

  /** A run that went, or found nothing: what waited is answered. A message that came meanwhile has asked for its own due time. */
  #settle(): void {
    const { kv } = this.#host.storage;
    if ((this.#time(DUE_KEY) ?? 0) <= this.#host.now()) {
      kv.delete(DUE_KEY);
    }
    kv.delete(SINCE_KEY);
  }

  #time(key: string): number | undefined {
    const held: unknown = this.#host.storage.kv.get(key);
    return typeof held === "number" && Number.isFinite(held) ? held : undefined;
  }
}
