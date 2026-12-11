// The windows of the browser box that browser tasks work in, one each (the commands spec, rule 82; the browser-box spec, rules 120 to 125): which
// window a task has. The box is told nothing here but `window_new` and `window_close`; every call of a task names its window as a plain argument, which `BrowserTasks` adds.
import { readBoxWindowOpened } from "@sylo/protocol/box/ops";
import type { SessionWindow, WindowState, WindowStore } from "./chrome-session.ts";
import type { Kept } from "./life.ts";

/** Where the windows a box start has are kept, so a restarted object still knows which task works in which. */
const WINDOWS_KEY = "box.windows";

/** One box call of the windows' own: `window_new` or `window_close`, answered as the box answers a call. */
export type WindowsOwn = (
  op: "window_new" | "window_close",
  args: { readonly [name: string]: string },
  /** The task the call is for: its place decides which browser is asked. */
  run: string,
) => Promise<{ readonly outcome: "done"; readonly text: string } | { readonly outcome: "refused" | "failed" | "lost"; readonly code?: string }>;

export interface WindowsParts {
  readonly kept: Kept;
  /** Where this browser's windows are kept; absent says the cloud box's. */
  readonly key?: string;
  /**
   * Where the windows are kept instead of `key`: the session record of the person's Chrome. There a claim is live only: a task that leaves a window loses its claim at
   * once, and the Chrome is told the windows it should have (`changed`) instead of being asked to close one, which a lost link cannot lose.
   */
  readonly store?: WindowStore;
  /** The claims of the session record changed: the Chrome is told the desired state, while its link is up (it is told at every admission regardless). */
  changed?(): void;
  /**
   * Whether the Chrome applies the desired state it is told. One that does not (an extension that predates it) is asked to close a window by call, as it always was, and
   * is told no state.
   */
  desires?(): boolean;
  /** Whether the browser these windows are of is the one the line serves now: a window call goes through the line, so none is made for another browser. */
  serving?(): boolean;
  /** The start of the box that runs now; none when no box does. */
  start(): string | undefined;
  readonly own: WindowsOwn;
  /**
   * Whether the box speaks windows (browser-box spec, minor 7): known only once it has said hello, so a new instance of the object, which has
   * not spoken to the box yet, connects first rather than answering for a box it has not asked.
   */
  supported(): boolean | Promise<boolean>;
  failed(error: unknown): void;
  /** Waits this long, as a timer does; none when absent. */
  pause?(ms: number): Promise<void>;
}

/** The person holds the browser in another task's window, which the box refuses a window for (browser-box spec, rule 123): a window waits for the hand-back. */
const PERSON_RETRY_MS = 3000;
const PERSON_TRIES = 200;
/** What a queued task answers when its run's deadline passed before its turn came: it is not run. */
const SKIPPED = Object.freeze({ skipped: true } as const);
/** `wait` is over when it is, or when `signal` aborts (the wait itself is left to run out). */
function untilAborted(wait: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) {
    return wait;
  }
  return new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
    void wait.then(resolve, resolve);
  });
}
/** The run a window call is made for when no task holds the window. */
export const NO_TASK = "";
/** The name the box gives its first window, which a task is given without it being named in its calls (browser-box spec, rule 121). */
const FIRST_WINDOW = "w1";

/** What the cloud box's windows are kept as, and what this keeps there: each task's window by run id, null for the first. */
interface Kept1 {
  readonly start: string;
  readonly held: { readonly [runId: string]: string | null };
  /** The first window is gone in this start (a call without a window came back `not_found`), so no task is given it again. */
  readonly firstGone?: boolean;
}

function isKept(value: unknown): value is Kept1 {
  return typeof value === "object" && value !== null && typeof (value as Kept1).start === "string" && typeof (value as Kept1).held === "object";
}

/** The cloud box's windows, kept under a key of their own in the shape they always had. */
function keyStore(kept: Kept, key: string): WindowStore {
  return {
    read: () => {
      const value = kept.get(key);
      if (!isKept(value)) {
        return undefined;
      }
      const windows = Object.fromEntries(Object.entries(value.held).map(([runId, window]) => [runId, { window }]));
      return { start: value.start, windows, ...(value.firstGone === true ? { firstGone: true as const } : {}) };
    },
    write: (state) => {
      const held = Object.fromEntries(Object.entries(state?.windows ?? {}).map(([runId, claim]) => [runId, claim.window]));
      const firstGone = state?.firstGone === true;
      if (state === undefined || (Object.keys(held).length === 0 && !firstGone)) {
        kept.delete(key);
      } else {
        kept.put(key, firstGone ? { start: state.start, held, firstGone } : { start: state.start, held });
      }
    },
  };
}

/** A task's claim: its window's name, null for the first window, none when it has no claim. */
function claimOf(state: WindowState | undefined, runId: string): string | null | undefined {
  return state?.windows[runId]?.window;
}

function claimed(state: WindowState | undefined, window: string | null): boolean {
  return Object.values(state?.windows ?? {}).some((claim) => claim.window === window);
}

/** How many ended tasks are remembered, so a call that straddles a task's end can't give it a window again. */
const MAX_ENDED = 500;

/** Why a task has no window. */
export type NoWindow = "unsupported" | "unreachable";

export class Windows {
  readonly #parts: WindowsParts;
  readonly #store: WindowStore;
  /** Whether the windows are in the session record, whose Chrome is told the windows it should have rather than asked to close one. */
  readonly #durable: boolean;
  /** The tasks that ended, which are given no window. */
  readonly #ended = new Set<string>();
  /** The start the first window was last given out under: given again under the same start, it is handed over with what the last task left on it. Memory alone. */
  #firstGivenAt: string | undefined;
  /** The tasks handed the first window with an earlier task's page still on it: how that page stands is not theirs. Memory alone. */
  readonly #handedOver = new Set<string>();
  /** Windows are given and taken back one at a time, so two tasks never both take the first. */
  #line: Promise<unknown> = Promise.resolve();
  constructor(parts: WindowsParts) {
    this.#parts = parts;
    this.#durable = parts.store !== undefined;
    this.#store = parts.store ?? keyStore(parts.kept, parts.key ?? WINDOWS_KEY);
  }

  /**
   * The window a task works in, as a call names it: none for the box's first window, else the window's id. A task that has none yet is given
   * one: the first window when no task has it, else a new window. `unsupported` when the box can't open another (a box of an earlier minor).
   * `mayTake` is asked in the step that would give the window, and a task it answers no for is given none (`unreachable`): a view opened on a
   * task that has since queued for the browser must not take a window number the task has no use for.
   * `signal` ends the task's wait in the line and in the box's refusals: past it nothing is given and the line is free for the next run.
   */
  async of(runId: string, mayTake?: () => boolean, signal?: AbortSignal): Promise<{ readonly window?: string } | NoWindow> {
    const state = this.#read();
    const known = claimOf(state, runId);
    if (this.#hasEnded(runId, state)) {
      return "unreachable";
    }
    return known !== undefined ? this.#named(known) : await this.#serially(() => this.#give(runId, mayTake, signal), signal);
  }

  /** The window a task works in, as a call names it, when it has one: never gives one, and a task that ended has none. */
  peek(runId: string): { readonly window?: string } | undefined {
    const state = this.#read();
    const known = this.#hasEnded(runId, state) ? undefined : claimOf(state, runId);
    return known === undefined ? undefined : this.#named(known);
  }

  /**
   * Whether the task was handed the first window with an earlier task's page still on it (the first window is never closed between tasks): until the
   * task moves its tab itself, a block or check on that page is the earlier task's, never this one's. A restart of the object forgets it.
   */
  handedOver(runId: string): boolean {
    return this.#handedOver.has(runId);
  }

  /** Whether the task ended in this instance (a restart of the object forgets it, and its claim went with its end). */
  #hasEnded(runId: string, _state?: WindowState): boolean {
    return this.#ended.has(runId);
  }

  /**
   * A task's window as a call names it: its own, or none for the first window, which a call without `window` works in (browser-box spec,
   * rule 121) and which is `not_found` once it is gone, never another window.
   */
  #named(window: string | null): { readonly window?: string } {
    return window === null ? {} : { window };
  }

  async #give(runId: string, mayTake?: () => boolean, signal?: AbortSignal): Promise<{ readonly window?: string } | NoWindow> {
    const start = this.#parts.start();
    if (start === undefined || this.#hasEnded(runId, this.#read())) {
      return "unreachable";
    }
    const state = this.#read() ?? { start, windows: {} };
    const had = claimOf(state, runId);
    if (had !== undefined) {
      return this.#named(had);
    }
    if (mayTake !== undefined && !mayTake()) {
      return "unreachable";
    }
    if (state.firstGone !== true && !claimed(state, null)) {
      if (this.#firstGivenAt === start) {
        this.#handedOver.add(runId);
      }
      this.#firstGivenAt = start;
      this.#claim(state, runId, null);
      return this.#named(null);
    }
    if (!(await this.#parts.supported())) {
      return "unsupported";
    }
    // The run may have queued while the box was asked what it speaks: the last look before a number is taken.
    if (mayTake !== undefined && !mayTake()) {
      return "unreachable";
    }
    return this.#open(runId, mayTake, signal);
  }

  /** A window of its own for the run, asked of the box while the person does not hold the browser, and claimed once the box has opened it. */
  async #open(runId: string, mayTake?: () => boolean, signal?: AbortSignal): Promise<{ readonly window?: string } | NoWindow> {
    if (this.#parts.serving?.() === false) {
      return "unreachable";
    }
    // (no state is told while the window is being made: it would not list it, and the Chrome would close the window it has just opened)
    const over = this.#store.opening?.();
    try {
      const answer = await this.#patiently("window_new", {}, runId, () => this.#hasEnded(runId, this.#read()) || (mayTake !== undefined && !mayTake()), signal);
      const opened = answer.outcome === "done" ? readBoxWindowOpened(answer.text) : undefined;
      if (opened === undefined) {
        return "unreachable";
      }
      // The box may have restarted while this waited for the person: the window is in the box that runs now, whose start is the one kept.
      const current = this.#parts.start();
      if (current === undefined) {
        return "unreachable";
      }
      const now = this.#store.read();
      this.#claim({ start: current, windows: now?.windows ?? {}, ...(now?.firstGone === true ? { firstGone: true as const } : {}) }, runId, opened.window);
      return { window: opened.window };
    } finally {
      over?.();
      // the claim, or none, is written: the Chrome is told what it should have now
      this.#changed();
    }
  }

  /**
   * A window call of the box's own, asked again while the person holds the browser, until they hand it back, `stop`, `signal` aborts or about ten minutes pass.
   * An aborted wait ends within the pause it is in, so the line is never held past the run's own deadline.
   */
  async #patiently(
    op: "window_new" | "window_close",
    args: { readonly [name: string]: string },
    run: string,
    stop: () => boolean,
    signal?: AbortSignal,
  ): ReturnType<WindowsOwn> {
    let answer = await this.#parts.own(op, args, run);
    const over = (): boolean => signal?.aborted === true;
    for (let tries = 0; tries < PERSON_TRIES && answer.outcome === "refused" && answer.code === "person_active" && !stop() && !over(); tries++) {
      await untilAborted(this.#parts.pause?.(PERSON_RETRY_MS) ?? new Promise<void>((resolve) => setTimeout(resolve, PERSON_RETRY_MS)), signal);
      if (over()) {
        break;
      }
      answer = await this.#parts.own(op, args, run);
    }
    return answer;
  }

  /**
   * A task ended or was stopped: its window closes, or is free for the next task when it is the first.
   * `inChrome` says the task worked in the person's own Chrome, which has no box to park after its tasks (the commands spec, rule 82): when it was
   * the last task holding a window there, the first window closes too, and with it the last window Sylo had open, so no tab group stays behind.
   * The extension then starts afresh with the next task, and so do the windows kept here. `before` runs first, with the window still open.
   * In the session record the claim goes and the Chrome is told the windows it should have, in this very turn with nothing awaited: a lost link loses nothing, as
   * the next admission tells it the same. (A last still of a task in their Chrome is taken by the task's end itself; only the cloud box's waits here.)
   */
  async release(runId: string, inChrome = false, before?: () => Promise<void>): Promise<void> {
    this.#ended.add(runId);
    this.#handedOver.delete(runId);
    if (this.#ended.size > MAX_ENDED) {
      this.#ended.delete(this.#ended.values().next().value as string);
    }
    if (this.#told()) {
      this.#forget(runId);
      await before?.().catch(() => undefined);
      return;
    }
    // What is taken of the window before it closes (a last still of its page) is waited for, and never fails the close. It waits outside the line,
    // as it can take a while behind another task's page load, and the windows given to and taken back from other tasks must not wait with it.
    await before?.().catch(() => undefined);
    await this.#leave(runId, inChrome);
  }

  /**
   * The bar Chrome shows for the task in this browser was closed, which closed what Sylo had open there: the task's window is forgotten, and nothing
   * is sent to the browser to close it, as that would be Sylo working in it again.
   */
  async drop(runId: string): Promise<void> {
    await this.#serially(async () => {
      const state = this.#read();
      if (state === undefined || !(runId in state.windows)) {
        return;
      }
      const { [runId]: _gone, ...rest } = state.windows;
      this.#store.write({ ...state, windows: rest });
    });
  }

  /**
   * A task works in another browser from now on: the window it had here closes (the first one stays, free for the next task), and it is given
   * none until it asks again, which is not ending it. `inChrome` as for `release`.
   */
  async leave(runId: string, inChrome = false): Promise<void> {
    if (this.#told()) {
      this.#forget(runId);
      return;
    }
    await this.#leave(runId, inChrome);
  }

  /** Whether the Chrome is told what it should have rather than asked to close: the windows are in the session record of a Chrome that applies the desired state. */
  #told(): boolean {
    return this.#durable && this.#parts.desires?.() !== false;
  }

  async #leave(runId: string, inChrome: boolean): Promise<void> {
    await this.#serially(async () => {
      const state = this.#read();
      const claim = state?.windows[runId];
      if (state === undefined || claim === undefined) {
        return;
      }
      const { [runId]: _gone, ...rest } = state.windows;
      const { firstGone: _first, ...bare } = state;
      const window = claim.window;
      // The last task holding a window in their Chrome: the extension starts afresh with the next, and the mark that its first window is gone goes with this one.
      const last = inChrome && Object.keys(rest).length === 0;
      const keepFirstGone = !last && state.firstGone === true;
      this.#store.write({ ...bare, windows: rest, ...(keepFirstGone ? { firstGone: true as const } : {}) });
      if (typeof window === "string") {
        await this.#patiently("window_close", { window }, runId, () => false).catch(() => undefined);
      }
      if (last && state.firstGone !== true) {
        await this.#patiently("window_close", { window: FIRST_WINDOW }, runId, () => true).catch(() => undefined);
      }
    });
  }

  /**
   * The claim of a task in the session record goes, in one turn with nothing awaited, and the Chrome is told the windows it should have: its window is not among
   * them (nor the first one, once no task is left). The last task's end lets the extension start afresh: the mark that its first window is gone goes with it.
   */
  #forget(runId: string): void {
    const value = this.#store.read();
    if (value === undefined || !(runId in value.windows)) {
      return;
    }
    const { [runId]: _gone, ...rest } = value.windows;
    const { firstGone: _first, ...bare } = value;
    const keepFirstGone = Object.keys(rest).length > 0 && value.firstGone === true;
    this.#store.write({ ...bare, windows: rest, ...(keepFirstGone ? { firstGone: true as const } : {}) });
    this.#changed();
  }

  /**
   * The box's first window is gone: a call without a window came back `not_found` and so did the check after it. It is given to no task for the
   * rest of this start, and the task that held it gets a window of its own with its next call (browser-box spec, rule 121: never re-homed).
   */
  async firstWindowGone(): Promise<void> {
    await this.#serially(async () => {
      const start = this.#parts.start();
      const state = this.#read();
      if (start === undefined || state?.firstGone === true) {
        return;
      }
      const windows = Object.fromEntries(Object.entries(state?.windows ?? {}).filter(([, claim]) => claim.window !== null));
      this.#store.write({ start, windows, firstGone: true });
    });
  }

  /**
   * The task's window is gone: its call, and the listing of that window after it, came back `not_found`, so something outside Sylo closed it (a person, a page, another
   * extension, a restarted worker). Its claim goes and nothing is sent to close it; the task is given another window by its next `of`. `window` is the name its call carried,
   * none for the first window, which is then given to no task again for this start (rule 121, never re-homed). False when the task no longer holds that window (another call
   * already settled it), so one loss is settled once. `firstToo` says the first window went at the same time (a Chrome of the cloud box that went away by itself).
   */
  async lost(runId: string, window: string | undefined, signal?: AbortSignal, also: { readonly firstToo?: boolean } = {}): Promise<boolean> {
    return await this.#serially(async () => {
      const state = this.#read();
      const claim = state?.windows[runId];
      if (state === undefined || claim === undefined || (claim.window ?? undefined) !== window) {
        return false;
      }
      if (window === undefined) {
        const windows = Object.fromEntries(Object.entries(state.windows).filter(([, held]) => held.window !== null));
        this.#store.write({ ...state, windows, firstGone: true });
      } else {
        const { [runId]: _gone, ...rest } = state.windows;
        // (the first window gone too: a task that still holds it keeps its claim, and its own call settles it)
        this.#store.write({ ...state, windows: rest, ...(also.firstToo === true ? { firstGone: true as const } : {}) });
      }
      this.#changed();
      return true;
    }, signal);
  }

  /**
   * The browser lists the windows it has (`names`, as `w1` and `w2`) each time its link is admitted, under the `start` of its worker: it is the one that knows
   * which windows exist, and the record kept here is rebuilt from what it says. A task keeps its window when the browser still has it, whichever start it was
   * recorded under (the same worker coming back, or this object restarted); a task whose window the browser no longer has (a worker that started again with
   * a new driver, a window closed while the link was down) is given another by its next call. The first window is no more gone than the new driver has yet to
   * make it: that mark is a start's own. Done in one step, with nothing awaited, so no call is given a window between the admission and this.
   *
   * A window the browser lists that no claim names is not in the desired state the Chrome is told, which closes it.
   */
  reconcile(start: string, names: readonly string[]): void {
    const value = this.#store.read();
    if (value === undefined) {
      return;
    }
    const windows = this.#listed(value.windows, names);
    this.#store.write({ start, windows, ...(value.start === start && value.firstGone === true ? { firstGone: true as const } : {}) });
  }

  /**
   * The windows the browser lists that no task claims are closed, one call each (for a browser that is told no desired state): none holds them, and the person's own
   * windows are never listed. A close that is refused or lost is left; the next admission lists them again.
   */
  closeUnclaimed(names: readonly string[]): void {
    const claims = new Set(Object.values(this.#read()?.windows ?? {}).map((claim) => claim.window ?? FIRST_WINDOW));
    for (const window of names.filter((name) => !claims.has(name))) {
      void this.#patiently("window_close", { window }, NO_TASK, () => true).catch(() => undefined);
    }
  }

  /** The claims the browser's own list still stands behind: a task's window it lists. */
  #listed(claims: { readonly [runId: string]: SessionWindow }, names: readonly string[]): { [runId: string]: SessionWindow } {
    return Object.fromEntries(Object.entries(claims).filter(([, claim]) => names.includes(claim.window === null ? FIRST_WINDOW : claim.window)));
  }

  /** The kept windows of the box that runs now; none for a box that went, whose windows went with it. */
  #read(): WindowState | undefined {
    const value = this.#store.read();
    return value !== undefined && value.start === this.#parts.start() ? value : undefined;
  }

  /** The task has `window` from now on (null is the first window). */
  #claim(state: WindowState, runId: string, window: string | null): void {
    this.#store.write({ ...state, windows: { ...state.windows, [runId]: { window } } });
    if (window === null) {
      this.#changed();
    }
  }

  /** The Chrome is told the desired state, when the windows are its session record's and it applies one. */
  #changed(): void {
    if (this.#told()) {
      this.#parts.changed?.();
    }
  }

  /**
   * `task` runs after those before it. With a `signal`, the caller stops waiting when it aborts and a task still queued then never runs, so a run past its deadline
   * leaves nothing behind in the line and what it waited behind does not wait on it.
   */
  #serially<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal === undefined) {
      const run = this.#line.then(task, task);
      this.#line = run.catch((error: unknown) => this.#parts.failed(error));
      return run;
    }
    signal.throwIfAborted();
    const turn = (): Promise<T | typeof SKIPPED> => (signal.aborted ? Promise.resolve(SKIPPED) : task());
    const run = this.#line.then(turn, turn);
    this.#line = run.catch((error: unknown) => this.#parts.failed(error));
    return new Promise<T>((resolve, reject) => {
      const stop = (): void => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      run.then(
        (value) => {
          signal.removeEventListener("abort", stop);
          return value === SKIPPED ? reject(signal.reason) : resolve(value as T);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", stop);
          reject(error);
        },
      );
    });
  }
}
