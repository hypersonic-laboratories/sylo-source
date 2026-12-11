// The sign-in and payment requests a task waits on, kept across a restart. A request lives in memory only (box/signins.ts, box/payments.ts), so a
// restart or a deploy forgets every one while the task that waited on it is still in storage, waiting: nothing would ever tell it. Each wait is
// written when the task starts waiting and dropped when its request ends; at the next start, the ones left are the tasks to tell.

/** The storage the waits are kept in: one value under one key, as a Durable Object's key-value storage has it. */
export interface WaitStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

const KEY = "box.requestWaits";

export class RequestWaits {
  readonly #storage: WaitStorage;

  constructor(storage: WaitStorage) {
    this.#storage = storage;
  }

  #read(): Record<string, string> {
    const held = this.#storage.get(KEY);
    return typeof held === "object" && held !== null ? (held as Record<string, string>) : {};
  }

  /** A task now waits on request `requestId`. */
  hold(runId: string, requestId: string): void {
    this.#storage.put(KEY, { ...this.#read(), [requestId]: runId });
  }

  /** The request ended: its task is told by the end itself, so nothing is left to tell. */
  release(requestId: string): void {
    const held = this.#read();
    if (requestId in held) {
      const { [requestId]: _, ...rest } = held;
      this.#storage.put(KEY, rest);
    }
  }

  /**
   * The tasks whose request is no longer held, once each: `isHeld` says whether a request is still alive in memory, and those that are keep their
   * wait. Called at start, with every request of the old instance gone.
   */
  orphaned(isHeld: (requestId: string) => boolean): string[] {
    const held = this.#read();
    const kept: Record<string, string> = {};
    const orphans: string[] = [];
    for (const [requestId, runId] of Object.entries(held)) {
      if (isHeld(requestId)) {
        kept[requestId] = runId;
      } else {
        orphans.push(runId);
      }
    }
    if (orphans.length > 0) {
      this.#storage.put(KEY, kept);
    }
    return [...new Set(orphans)];
  }
}
