// The calls this browser has begun, kept for as long as the browser runs, so a service worker that was stopped and started again does not run a
// call twice when the edge sends it again. Only the ids and when they began are kept, never what a call said or answered. They are kept as long as the
// edge holds the session (ten minutes: the time an answer is kept, rule 18), not by count, so a long task that makes hundreds of calls in that time
// cannot push the id of a call out that the edge may still ask again.
import { RESULT_KEPT_MS } from "@sylo/protocol/box/ops";

const KEY = "calls";
/** What is kept at most, whatever the time: a bound on the storage and not on the session. A task would have to make this many calls in ten minutes. */
const MOST = 8192;

/** Where the ids are kept: the browser's session storage, which the browser clears when it exits. */
export interface SeenStorage {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export class SeenCalls {
  readonly #storage: SeenStorage;
  readonly #now: () => number;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(storage: SeenStorage, now: () => number = Date.now) {
    this.#storage = storage;
    this.#now = now;
  }

  /** Writes the call down. False when it was begun before (by this worker or one before it), which only a call that changes nothing may repeat. */
  begin(callId: string): Promise<boolean> {
    const next = this.#chain.then(() => this.#begin(callId));
    this.#chain = next.catch(() => undefined);
    return next;
  }

  async #begin(callId: string): Promise<boolean> {
    const now = this.#now();
    const stored = (await this.#storage.get([KEY]).catch(() => ({}) as Record<string, unknown>))[KEY];
    const kept = readKept(stored, now).filter(([, at]) => now - at < RESULT_KEPT_MS);
    if (kept.some(([id]) => id === callId)) {
      return false;
    }
    await this.#storage.set({ [KEY]: [...kept, [callId, now]].slice(-MOST) }).catch(() => undefined);
    return true;
  }
}

/** The ids kept and when each began; an entry of the earlier shape (an id alone) began now, so it is kept for the time from here. */
function readKept(stored: unknown, now: number): [string, number][] {
  if (!Array.isArray(stored)) {
    return [];
  }
  const kept: [string, number][] = [];
  for (const each of stored) {
    if (typeof each === "string") {
      kept.push([each, now]);
    } else if (Array.isArray(each) && typeof each[0] === "string" && typeof each[1] === "number") {
      kept.push([each[0], each[1]]);
    }
  }
  return kept;
}
