// The clock that makes sure a task's result reaches its chat (the commands spec, rule I1 for `done`). A task that reports to the conversation hands its
// result to a turn, which tells it in its own words; nothing used to check that a turn did. When the task ends, the line it owes if no turn has spoken
// by then waits here, sealed in the store's checkpoints, and `Runs` says it once the time is up, so a restart or a deploy loses neither the clock nor the line.
import type { CheckpointStore } from "./store.ts";

/** Where the lines still owed are kept. Not a run's key: it outlives every run. */
export const TASK_TOLD_KEY = "task-told";
/** How long a task's chat may go without a line about its result before Sylo writes one itself. */
export const REPORT_TOLD_MS = 90_000;
/** The most lines owed at once; a newer one pushes the oldest out. */
const MAX_OWED = 40;
/** How long after a line could not be said (no keys to write with, a store that failed) the next try is, and how many tries are made before it is let go (about half a day). */
export const TOLD_RETRY_MS = 5 * 60_000;
const MAX_TRIES = 150;

/** A line a finished task owes its chat. Content: `line` is sealed with the checkpoint. */
export interface Owed {
  readonly runId: string;
  /** The chat the task started in: a side thread's id, or the main chat without one. */
  readonly thread?: string;
  /** The words, as they are said: fixed when the task ended, so what is said does not depend on anything read later. */
  readonly line: string;
  /** The transcript's highest seq when the task ended: only a message after it can be the conversation telling the result. */
  readonly after: number;
  /** When the line is owed if no one has told the result. */
  readonly due: number;
  /** How many times saying it failed so far; absent before the first. */
  readonly tries?: number;
}

export class ReportClock {
  readonly #store: CheckpointStore;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(store: CheckpointStore) {
    this.#store = store;
  }

  /** Starts the clock of a task's result. A clock already running for the task is left as it was, so a restart's second try at the end does not move it. */
  arm(owed: Owed): Promise<void> {
    return this.#locked(async () => {
      const all = await this.#read();
      if (all.some((each) => each.runId === owed.runId)) {
        return;
      }
      await this.#write([...all, owed].slice(-MAX_OWED));
    });
  }

  /** The lines whose time is up, oldest first. */
  due(now: number): Promise<readonly Owed[]> {
    return this.#locked(async () => (await this.#read()).filter((each) => each.due <= now));
  }

  /** When the next line is owed, if any is. */
  next(): Promise<number | undefined> {
    return this.#locked(async () => {
      const all = await this.#read();
      return all.length === 0 ? undefined : Math.min(...all.map((each) => each.due));
    });
  }

  /** Saying the line failed: it is tried again at `due`, until the tries run out and it is let go. */
  retry(runId: string, due: number): Promise<void> {
    return this.#locked(async () => {
      const all = await this.#read();
      await this.#write(
        all.flatMap((each) => {
          if (each.runId !== runId) {
            return [each];
          }
          const tries = (each.tries ?? 0) + 1;
          return tries >= MAX_TRIES ? [] : [{ ...each, due, tries }];
        }),
      );
    });
  }

  /** The task's line is said, or not owed after all: the clock stops. */
  settle(runId: string): Promise<void> {
    return this.#locked(async () => {
      const all = await this.#read();
      if (all.some((each) => each.runId === runId)) {
        await this.#write(all.filter((each) => each.runId !== runId));
      }
    });
  }

  /** A side thread was erased: nothing is owed to it. */
  forget(thread: string): Promise<void> {
    return this.#locked(async () => {
      const all = await this.#read();
      if (all.some((each) => each.thread === thread)) {
        await this.#write(all.filter((each) => each.thread !== thread));
      }
    });
  }

  #locked<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(task, task);
    this.#chain = run.catch(() => undefined);
    return run;
  }

  async #read(): Promise<readonly Owed[]> {
    const bytes = await this.#store.get(TASK_TOLD_KEY);
    if (bytes === undefined) {
      return [];
    }
    try {
      const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
      return Array.isArray(value) ? value.filter(isOwed) : [];
    } catch {
      return [];
    }
  }

  async #write(all: readonly Owed[]): Promise<void> {
    if (all.length === 0) {
      await this.#store.delete(TASK_TOLD_KEY);
      return;
    }
    await this.#store.put(TASK_TOLD_KEY, new TextEncoder().encode(JSON.stringify(all)));
  }
}

function isOwed(value: unknown): value is Owed {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { runId, thread, line, after, due, tries } = value as Record<string, unknown>;
  return (
    typeof runId === "string" &&
    (thread === undefined || typeof thread === "string") &&
    typeof line === "string" &&
    typeof after === "number" &&
    typeof due === "number" &&
    (tries === undefined || typeof tries === "number")
  );
}
