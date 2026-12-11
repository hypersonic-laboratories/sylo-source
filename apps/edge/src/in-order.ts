/** What a queue does about a task that holds it too long. */
export interface InOrderOptions {
  /**
   * How long one task may hold the queue before the tasks after it start anyway. It goes on, and its caller still gets its result; it is just no
   * longer in order with them. Unset, a task holds the queue until it ends, however long that is.
   */
  readonly holdMs?: number;
  /** Told once, when a task has held the queue for `holdMs`: its name, never anything it carries. */
  readonly held?: (name: string, ms: number) => void;
  readonly now?: () => number;
}

/** The task holding the queue: its name, and since when it has. */
export interface QueueHead {
  readonly name: string;
  readonly since: number;
}

type Name = string | (() => string);

/**
 * Runs tasks one at a time, in the order they were queued, each to the end of its awaits before the next starts, unless it holds the queue past
 * `holdMs`. That bound is what keeps one task waiting on something that never comes (a stalled upstream, or a lock whose holder is itself
 * queued behind it) from holding every later task, the next connection's `hello` among them, until the object is reset.
 */
export class InOrder {
  #last: Promise<unknown> = Promise.resolve();
  #head: { readonly name: Name; readonly since: number } | undefined;
  readonly #options: InOrderOptions;

  constructor(options: InOrderOptions = {}) {
    this.#options = options;
  }

  /**
   * Queues `task`. A task that fails rejects to its caller, and the tasks after it run all the same. `name` is what a log says it was. With
   * `aheadAfterMs`, the task starts out of turn once the task holding the queue has held it that long; its place in the queue still waits for it
   * to end, so the tasks queued after it come after it.
   */
  run<T>(task: () => Promise<T>, name: Name = "task", options: { readonly aheadAfterMs?: number } = {}): Promise<T> {
    const turn = Promise.withResolvers<void>();
    const previous = this.#last;
    this.#last = turn.promise;
    const { aheadAfterMs } = options;
    if (aheadAfterMs === undefined) {
      return previous.then(() => this.#start(task, name, turn.resolve));
    }
    const result = Promise.withResolvers<T>();
    let ahead: Promise<T> | undefined;
    let inTurn = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = (): void => {
      timer = undefined;
      if (inTurn || ahead !== undefined) {
        return;
      }
      const head = this.#head;
      const wait = head === undefined ? aheadAfterMs : head.since + aheadAfterMs - this.#now();
      if (head !== undefined && wait <= 0) {
        ahead = invoke(task);
        ahead.then(result.resolve, result.reject);
        return;
      }
      timer = setTimeout(look, Math.max(1, wait));
    };
    look();
    void previous.then(() => {
      inTurn = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      const started = ahead;
      const running = this.#start(() => started ?? task(), name, turn.resolve);
      if (started === undefined) {
        running.then(result.resolve, result.reject);
      }
    });
    return result.promise;
  }

  /** The task holding the queue now, or undefined while none does (the last one ended, or held it too long and let it go). */
  head(): QueueHead | undefined {
    const head = this.#head;
    return head === undefined ? undefined : { name: nameOf(head.name), since: head.since };
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  #start<T>(task: () => Promise<T>, name: Name, release: () => void): Promise<T> {
    const now = (): number => this.#now();
    const head = { name, since: now() };
    this.#head = head;
    const letGo = (): void => {
      if (this.#head === head) {
        this.#head = undefined;
      }
      release();
    };
    const { holdMs } = this.#options;
    const timer =
      holdMs === undefined
        ? undefined
        : setTimeout(() => {
            // Let go whatever the log does: a log that throws neither holds the queue again nor escapes the timer.
            try {
              this.#options.held?.(nameOf(name), now() - head.since);
            } catch {
              // A log's failure is not the queue's.
            }
            letGo();
          }, holdMs);
    const running = invoke(task);
    const ended = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      letGo();
    };
    running.then(ended, ended);
    return running;
  }
}

/** What the per-sender order does about a task that holds a sender's later tasks too long. */
export interface InOrderBySenderOptions {
  readonly now?: () => number;
}

/** Per task: how long it is held. */
export interface InOrderBySenderRun {
  /** The task starts out of turn at this many milliseconds, as a hello does (`InOrder`, `aheadAfterMs`). */
  readonly aheadAfterMs?: number;
  /**
   * How long the task waits for its sender's task before it, counted from its arrival, and for the task holding the queue: past it the task runs
   * out of turn, beside the one that still runs. Given only for the person's own messages, so one frame waiting on something slow (a lock, a
   * device) never holds back the next message from that connection; every other frame keeps its place behind its sender's earlier frame and
   * the queue's holder, whatever it waits on.
   */
  readonly holdMs?: number;
}

/**
 * A queue's tasks kept in order per sender as well, past the queue's hold limit: a task whose sender's task before it was let go and still runs
 * gives up its turn, and takes a turn again once that task ends, so it never runs beside the queue's other tasks, nor before its sender's, unless
 * its sender's task before it has held it for the task's `holdMs` (`InOrderBySenderRun`).
 */
export class InOrderBySender<K extends WeakKey> {
  readonly #queue: InOrder;
  readonly #last = new WeakMap<K, { done: boolean; ended: Promise<void> }>();
  readonly #options: InOrderBySenderOptions;

  constructor(queue: InOrder, options: InOrderBySenderOptions = {}) {
    this.#queue = queue;
    this.#options = options;
  }

  run(sender: K, task: () => Promise<void>, name: Name = "task", options: InOrderBySenderRun = {}): Promise<void> {
    const { holdMs } = options;
    const now = this.#options.now ?? Date.now;
    const arrivedAt = now();
    const before = this.#last.get(sender);
    const last = { done: false, ended: Promise.resolve() };
    // Done as the task ends, before anything awaiting it runs, so the sender's next task never takes a finished one for one still running.
    const once = async (): Promise<void> => {
      try {
        await task();
      } finally {
        last.done = true;
      }
    };
    // A task given a `holdMs` starts out of turn once the task holding the queue has held it that long, as a connection's hello does, so it
    // waits behind a held one no longer than that.
    const ahead = options.aheadAfterMs ?? holdMs;
    const inTurn = this.#queue.run(
      async (): Promise<{ readonly after: Promise<void> } | undefined> => {
        if (before !== undefined && !before.done) {
          return { after: holdMs === undefined ? before.ended : Promise.race([before.ended, delay(arrivedAt + holdMs - now())]) };
        }
        await once();
        return undefined;
      },
      name,
      ahead === undefined ? {} : { aheadAfterMs: ahead },
    );
    const handled = inTurn.then((waiting) =>
      waiting === undefined ? undefined : waiting.after.then(() => this.#queue.run(once, name, holdMs === undefined ? {} : { aheadAfterMs: holdMs })),
    );
    last.ended = handled.then(
      () => undefined,
      () => undefined,
    );
    this.#last.set(sender, last);
    return handled;
  }
}

/** A message's place in the order the person's messages arrived (`PlacesInOrder`). */
export interface Place {
  /** Settles once every message that arrived before this one was stored or its send ended. */
  readonly turn: () => Promise<void>;
  /** This message was stored, or its send ended without storing it: the messages after it go on. Asked again, it does nothing. */
  readonly leave: () => void;
}

/**
 * The person's messages stored in the order they arrived, whichever finishes its own work first. A message that passed a held frame of its
 * own connection (`InOrderBySenderRun`, `holdMs`) still waits for the messages that arrived before it, a picture still being filed among them,
 * so it never takes an earlier place in the conversation than one sent before it. A place is taken when the message arrives, before anything
 * is awaited, and left once its message is stored or its send has ended, stored or not, so no place is ever held by a message that isn't coming.
 */
export class PlacesInOrder {
  #last: Promise<void> = Promise.resolve();

  take(): Place {
    const before = this.#last;
    const own = Promise.withResolvers<void>();
    this.#last = Promise.all([before, own.promise]).then(() => undefined);
    return { turn: () => before, leave: () => own.resolve() };
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function invoke<T>(task: () => Promise<T>): Promise<T> {
  try {
    return task();
  } catch (error) {
    return Promise.reject(error);
  }
}

function nameOf(name: Name): string {
  return typeof name === "string" ? name : name();
}
