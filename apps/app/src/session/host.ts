// A host for a body written as hooks, with no React under it: the session's body (owner.ts) runs here once for the life of the process, so a root
// layout that mounts again (Android bringing the task back) finds the session as it was. The cells follow React's rules, nothing more: `Object.is`
// on dependencies, effects in order after the body, cleanups before a re-run and in reverse on `dispose`, a state set from inside the run re-runs
// the body until nothing is dirty.

export interface Hooks {
  memo<T>(make: () => T, deps: readonly unknown[]): T;
  // biome-ignore lint/suspicious/noConfusingVoidType: the shape of React's EffectCallback, which the builders were written for
  effect(run: () => void | (() => void), deps?: readonly unknown[]): void;
  state<T>(initial: T | (() => T)): [T, (next: T | ((was: T) => T)) => void];
  callback<F extends (...args: never[]) => unknown>(fn: F, deps: readonly unknown[]): F;
  ref<T>(initial: T): { current: T };
  external<T>(subscribe: (listener: () => void) => () => void, read: () => T): T;
}

/** A builder's parameters after its `Hooks`: the shape of the `use` wrapper that runs it with React's hooks. */
export type Rest<F> = F extends (h: Hooks, ...rest: infer R) => unknown ? R : never;

export interface Host {
  /** Runs the body and its effects until nothing is dirty. */
  run(): void;
  /** Runs now what a set from outside scheduled for the next microtask. */
  flush(): void;
  /** Runs every effect's cleanup, last first, and drops every cell; a set after this changes nothing. */
  dispose(): void;
  readonly isDisposed: boolean;
}

const MAX_ROUNDS = 50;

// biome-ignore lint/suspicious/noConfusingVoidType: as `Hooks.effect`
type Effect = { kind: "effect"; deps: readonly unknown[] | undefined; cleanup: void | (() => void); pending: (() => void | (() => void)) | undefined };
type External = {
  kind: "external";
  subscribe: (listener: () => void) => () => void;
  read: () => unknown;
  value: unknown;
  unsubscribe: (() => void) | undefined;
  subscribed: ((listener: () => void) => () => void) | undefined;
};
type Cell =
  | { kind: "memo"; value: unknown; deps: readonly unknown[] }
  | Effect
  | { kind: "state"; value: unknown; set: (next: unknown) => void }
  | { kind: "ref"; ref: { current: unknown } }
  | External;

const same = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((value, at) => Object.is(value, b[at]));

export function createHost(body: (h: Hooks) => void): Host {
  const cells: Cell[] = [];
  let at = 0;
  let isFirst = true;
  let running = false;
  let isDisposed = false;
  let isDirty = false;
  let isScheduled = false;

  const schedule = () => {
    if (isDisposed) return;
    isDirty = true;
    if (running || isScheduled) return;
    isScheduled = true;
    queueMicrotask(() => {
      isScheduled = false;
      if (!isDisposed && isDirty) run();
    });
  };

  /** The cell this call of the body owns, or undefined on the first run, which makes it. */
  const take = <K extends Cell["kind"]>(kind: K): Extract<Cell, { kind: K }> | undefined => {
    const cell = cells[at];
    if (!isFirst && cell?.kind !== kind) throw new Error(`a run called ${kind} where the first called ${cell?.kind ?? "nothing"} (cell ${at})`);
    at += 1;
    return cell as Extract<Cell, { kind: K }> | undefined;
  };
  const put = (cell: Cell): void => {
    cells[at - 1] = cell;
  };

  const hooks: Hooks = {
    memo<T>(make: () => T, deps: readonly unknown[]): T {
      const cell = take("memo");
      if (cell !== undefined && same(cell.deps, deps)) return cell.value as T;
      const value = make();
      put({ kind: "memo", value, deps });
      return value;
    },
    effect(make, deps) {
      const cell = take("effect");
      if (cell === undefined) {
        put({ kind: "effect", deps, cleanup: undefined, pending: make });
        return;
      }
      if (deps !== undefined && cell.deps !== undefined && same(cell.deps, deps)) return;
      cell.deps = deps;
      cell.pending = make;
    },
    state<T>(initial: T | (() => T)): [T, (next: T | ((was: T) => T)) => void] {
      let cell = take("state");
      if (cell === undefined) {
        const made = {
          kind: "state" as const,
          value: typeof initial === "function" ? (initial as () => unknown)() : initial,
          set: (next: unknown) => {
            if (isDisposed) return;
            const value = typeof next === "function" ? (next as (was: unknown) => unknown)(made.value) : next;
            if (Object.is(value, made.value)) return;
            made.value = value;
            schedule();
          },
        };
        put(made);
        cell = made;
      }
      return [cell.value as T, cell.set as (next: T | ((was: T) => T)) => void];
    },
    callback<F extends (...args: never[]) => unknown>(fn: F, deps: readonly unknown[]): F {
      return hooks.memo(() => fn, deps);
    },
    ref<T>(initial: T): { current: T } {
      let cell = take("ref");
      if (cell === undefined) {
        cell = { kind: "ref", ref: { current: initial } };
        put(cell);
      }
      return cell.ref as { current: T };
    },
    external<T>(subscribe: (listener: () => void) => () => void, read: () => T): T {
      let cell = take("external");
      if (cell === undefined) {
        cell = { kind: "external", subscribe, read, value: undefined, unsubscribe: undefined, subscribed: undefined };
        put(cell);
      }
      cell.subscribe = subscribe;
      cell.read = read;
      cell.value = read();
      return cell.value as T;
    },
  };

  // React's order: every changed effect's cleanup first, then every changed effect, in the order they were called
  const commit = () => {
    for (const cell of cells) {
      if (cell.kind === "effect" && cell.pending !== undefined) {
        const was = cell.cleanup;
        cell.cleanup = undefined;
        if (typeof was === "function") was();
      } else if (cell.kind === "external" && cell.subscribed !== cell.subscribe) {
        cell.unsubscribe?.();
        cell.unsubscribe = undefined;
      }
    }
    for (const cell of cells) {
      if (isDisposed) return;
      if (cell.kind === "effect" && cell.pending !== undefined) {
        const make = cell.pending;
        cell.pending = undefined;
        cell.cleanup = make();
      } else if (cell.kind === "external" && cell.subscribed !== cell.subscribe) {
        cell.subscribed = cell.subscribe;
        cell.unsubscribe = cell.subscribe(() => {
          if (!Object.is(cell.read(), cell.value)) schedule();
        });
        // a change between the read and the subscription
        if (!Object.is(cell.read(), cell.value)) schedule();
      }
    }
  };

  function run(): void {
    if (isDisposed) return;
    if (running) {
      isDirty = true;
      return;
    }
    running = true;
    try {
      for (let rounds = 0; ; rounds += 1) {
        if (rounds >= MAX_ROUNDS) throw new Error(`the session body did not settle in ${MAX_ROUNDS} runs`);
        isDirty = false;
        at = 0;
        body(hooks);
        if (!isFirst && at !== cells.length) throw new Error(`a run called ${at} cells where the first called ${cells.length}`);
        isFirst = false;
        commit();
        if (isDisposed || !isDirty) break;
      }
    } finally {
      running = false;
    }
  }

  return {
    run,
    flush() {
      if (!isDisposed && isDirty && !running) run();
    },
    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      for (let index = cells.length - 1; index >= 0; index -= 1) {
        const cell = cells[index];
        if (cell?.kind === "effect") {
          const was = cell.cleanup;
          cell.cleanup = undefined;
          if (typeof was === "function") was();
        } else if (cell?.kind === "external") {
          cell.unsubscribe?.();
        }
      }
      cells.length = 0;
    },
    get isDisposed() {
      return isDisposed;
    },
  };
}

/** A value held outside any host that a body reads through `external`, set from anywhere. */
export class Slot<T> {
  #value: T;
  readonly #listeners = new Set<() => void>();
  constructor(initial: T) {
    this.#value = initial;
  }
  readonly get = (): T => this.#value;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  set(next: T): void {
    if (Object.is(next, this.#value)) return;
    this.#value = next;
    for (const listener of [...this.#listeners]) listener();
  }
}
