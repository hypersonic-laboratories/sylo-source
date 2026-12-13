// The plan a person is on, as the backend says it (backend API spec, rule 174). Your Sylo keeps the last answer in its own storage, a plan's name and
// when it was read, so the ledger's plan stays a synchronous read and a backend that can't be reached changes nothing for the person. A plan never
// read is no plan: the caller takes Free, nothing is stored, and the next read still happens. It is read when a session opens, when paid work finds it
// old, and before an answer the person's screen asked for once it is `PLAN_ASKED_FRESH_MS` old.
import type { Log } from "./log.ts";
import { PLAN_IDS, type PlanId } from "./sparks.ts";
import type { BackendAnswer } from "./sylo-backend.ts";

const PLAN_KEY = "plan.known";
/** How long a plan stands while paid work runs before it is read again. A plan a maintainer changed reaches a busy Sylo within this. */
export const PLAN_READ_EVERY_MS = 5 * 60_000;
/** How old a plan may be for an answer the person's screen asked for, so a plan bought a moment ago shows on it; also how often such asks may read. */
export const PLAN_ASKED_FRESH_MS = 10_000;
/** How soon a read is tried again after one that failed, and at most how often an opening session asks for one. */
export const PLAN_RETRY_MS = 60_000;
/** The longest an answer waits for a read: past it, it goes on with what is known, and the read finishes by itself. */
export const PLAN_WAIT_MS = 5_000;

export interface PlanReadHost {
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly now: () => number;
  /** Asks the backend. Throwing counts as a failed read. */
  readonly read: () => Promise<BackendAnswer<{ readonly plan: PlanId }>>;
  readonly waitUntil: (work: Promise<unknown>) => void;
  readonly log: Log;
  /** Told when the plan read is not the one held before, the first read included. */
  readonly changed?: () => void;
}

interface Known {
  readonly plan: PlanId;
  readonly at: number;
}

function knownOf(held: unknown): Known | undefined {
  if (typeof held !== "object" || held === null) {
    return undefined;
  }
  const { plan, at } = held as { readonly plan?: unknown; readonly at?: unknown };
  return PLAN_IDS.includes(plan as PlanId) && typeof at === "number" && Number.isFinite(at) ? { plan: plan as PlanId, at } : undefined;
}

export class PlanRead {
  readonly #host: PlanReadHost;
  #known: Known | undefined;
  /** When a read last began, in this object's memory: it only spaces out tries, so losing it at a restart costs one read. */
  #triedAt: number | undefined;
  /** Whether that read failed: a backend that is down then holds a screen's asks to `PLAN_RETRY_MS`, adding no wait to each answer. */
  #failed: boolean = false;
  #reading: Promise<void> | undefined;

  constructor(host: PlanReadHost) {
    this.#host = host;
    this.#known = knownOf(host.storage.kv.get(PLAN_KEY));
  }

  /** The plan last read, or undefined while none has been. */
  known(): PlanId | undefined {
    return this.#known?.plan;
  }

  /** For each check of paid work: starts a read once the last one is old, and never waits for it. */
  due(): void {
    const now = this.#host.now();
    if (this.#known === undefined || now - this.#known.at >= PLAN_READ_EVERY_MS) {
      this.#tryRead(now, PLAN_RETRY_MS);
    }
  }

  /** For a session opening: a plan changed since the last read shows now, whatever its age. Never waits. */
  opened(): void {
    this.#tryRead(this.#host.now(), PLAN_RETRY_MS);
  }

  /** For an answer that tells the plan: waits, within `PLAN_WAIT_MS`, for the read going on or for the one this starts if it is due. */
  async settled(): Promise<void> {
    this.due();
    await this.#waitForRead();
  }

  /**
   * For an answer the person's screen asked for: a plan held `PLAN_ASKED_FRESH_MS` or longer is read again first, so one bought a moment ago is the one
   * told, and the answer waits as `settled`'s does. Such asks try at most once per `PLAN_ASKED_FRESH_MS`, and not within `PLAN_RETRY_MS` of a failed read.
   */
  async asked(): Promise<void> {
    const now = this.#host.now();
    if (this.#known === undefined || now - this.#known.at >= PLAN_ASKED_FRESH_MS) {
      this.#tryRead(now, this.#failed ? PLAN_RETRY_MS : PLAN_ASKED_FRESH_MS);
    }
    await this.#waitForRead();
  }

  /** Waits for the read going on, if one is, within `PLAN_WAIT_MS`. */
  async #waitForRead(): Promise<void> {
    const reading = this.#reading;
    if (reading === undefined) {
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, PLAN_WAIT_MS);
      void reading.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** Starts a read unless one is going on or the last began less than `spacing` ago. */
  #tryRead(now: number, spacing: number): void {
    if (this.#reading !== undefined || (this.#triedAt !== undefined && now - this.#triedAt < spacing)) {
      return;
    }
    this.#triedAt = now;
    this.#reading = this.#read()
      .then((read) => {
        this.#failed = !read;
      })
      .catch(() => {
        this.#failed = true;
        this.#host.log("plan.unread", { code: "error" });
      })
      .finally(() => {
        this.#reading = undefined;
      });
    this.#host.waitUntil(this.#reading);
  }

  /** Whether the backend said a plan, now held and stored. */
  async #read(): Promise<boolean> {
    const answer = await this.#host.read().catch(() => undefined);
    if (answer === undefined || !answer.ok) {
      // Kept as it was: an outage, or a backend or keeper that doesn't serve the route yet, moves nobody to Free.
      this.#host.log("plan.unread", { code: answer === undefined ? "unreachable" : answer.code });
      return false;
    }
    const known: Known = { plan: answer.body.plan, at: this.#host.now() };
    if (known.plan !== this.#known?.plan) {
      this.#host.log("plan.changed", { plan: known.plan, was: this.#known?.plan ?? "none" });
    }
    const moved = known.plan !== this.#known?.plan;
    this.#known = known;
    this.#host.storage.kv.put(PLAN_KEY, known);
    if (moved) {
      this.#host.changed?.();
    }
    return true;
  }
}
