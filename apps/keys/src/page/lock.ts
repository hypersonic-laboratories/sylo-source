// The idle lock (client protocol rule 917): the page locks after 15 minutes without the person's input, or up to 60 by their choice. The
// app tells the page of the person's input (`touch`); the page alone decides when it locks.
//
// A timer alone isn't a deadline: a frozen tab runs none, a throttled one runs them late, and a sleeping laptop wakes with them still
// pending. So the lock keeps its deadlines on two clocks, the wall clock (which runs through sleep) and the monotonic one (which no one can
// set back), and the page checks them before every use and every touch; whichever passes first locks. The timer only locks sooner.
//
// It also keeps a cap from the unlock that input doesn't extend: 12 hours, the design's bound for a shared computer (its "short unlock"
// mitigation, matching the 12-hour grant a shared computer gets). It is not the longest a browser stays signed in: a "My computer" browser
// stays signed in for 30 days, and the cap does not follow that. The app reports input, so a script on the app's origin could otherwise keep
// the page unlocked for good by touching it; the cap bounds that to a day's use, and one more Touch ID.

export const DEFAULT_MINUTES = 15;
export const MOST_MINUTES = 60;
/** The most an unlock lasts, input or not. */
export const MOST_UNLOCKED_HOURS = 12;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The timers the lock runs on: the browser's, or a test's. */
export interface Timers {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

/** The clocks it reads, in milliseconds: the wall clock (`Date.now`) and a monotonic one (`performance.now`). */
export interface Clock {
  wall(): number;
  monotonic(): number;
}

export const SYSTEM_CLOCK: Clock = { wall: () => Date.now(), monotonic: () => performance.now() };

/** A moment on both clocks. */
interface Moment {
  readonly wall: number;
  readonly monotonic: number;
}

const left = (now: Moment, deadline: Moment): number => Math.min(deadline.wall - now.wall, deadline.monotonic - now.monotonic);
const after = (at: Moment, ms: number): Moment => ({ wall: at.wall + ms, monotonic: at.monotonic + ms });
const reached = (now: Moment, deadline: Moment): boolean => now.wall >= deadline.wall || now.monotonic >= deadline.monotonic;

export class IdleLock {
  readonly #timers: Timers;
  readonly #clock: Clock;
  readonly #ms: number;
  readonly #onLock: () => void;
  #timer: unknown;
  /** While unlocked: when it locks without input, and when it locks whatever the input. */
  #idle: Moment | undefined;
  #cap: Moment | undefined;

  /** A lock after `minutes` without input, from 1 to 60: anything else is the default 15. */
  constructor(timers: Timers, onLock: () => void, minutes = DEFAULT_MINUTES, clock: Clock = SYSTEM_CLOCK) {
    const chosen = Number.isInteger(minutes) && minutes >= 1 && minutes <= MOST_MINUTES ? minutes : DEFAULT_MINUTES;
    this.#timers = timers;
    this.#clock = clock;
    this.#ms = chosen * MINUTE_MS;
    this.#onLock = onLock;
  }

  /** How long the page stays unlocked without input. */
  get ms(): number {
    return this.#ms;
  }

  #now(): Moment {
    return { wall: this.#clock.wall(), monotonic: this.#clock.monotonic() };
  }

  /** Starts the deadlines, at an unlock. */
  start(): void {
    const now = this.#now();
    this.#cap = after(now, MOST_UNLOCKED_HOURS * HOUR_MS);
    this.#extend(now);
  }

  /** At the person's input: the idle deadline moves on, unless a deadline has passed already, when it locks instead. Whether it is open. */
  touch(): boolean {
    if (!this.open()) {
      return false;
    }
    this.#extend(this.#now());
    return true;
  }

  /** Whether it is unlocked and within both deadlines. One that has passed locks it now. */
  open(): boolean {
    const idle = this.#idle;
    const cap = this.#cap;
    if (idle === undefined || cap === undefined) {
      return false;
    }
    const now = this.#now();
    if (reached(now, idle) || reached(now, cap)) {
      this.stop();
      this.#onLock();
      return false;
    }
    return true;
  }

  /** The milliseconds until it locks if no input comes: the least of the idle deadline and the cap, on both clocks. Undefined while locked;
   * 0 when one has passed (the next check locks it). A session intent signed by the page lasts no longer than this (rule 917). */
  msLeft(): number | undefined {
    const idle = this.#idle;
    const cap = this.#cap;
    if (idle === undefined || cap === undefined) {
      return undefined;
    }
    const now = this.#now();
    return Math.max(0, Math.min(left(now, idle), left(now, cap)));
  }

  #extend(now: Moment): void {
    const cap = this.#cap ?? now;
    this.#idle = after(now, this.#ms);
    this.#clear();
    this.#timer = this.#timers.setTimeout(
      () => {
        this.#timer = undefined;
        this.stop();
        this.#onLock();
      },
      Math.max(0, Math.min(this.#ms, cap.monotonic - now.monotonic)),
    );
  }

  #clear(): void {
    if (this.#timer !== undefined) {
      this.#timers.clearTimeout(this.#timer);
      this.#timer = undefined;
    }
  }

  /** Stops the wait and forgets the deadlines, at a lock for any reason. */
  stop(): void {
    this.#clear();
    this.#idle = undefined;
    this.#cap = undefined;
  }

  /** Whether the wait is running. */
  get running(): boolean {
    return this.#timer !== undefined;
  }
}
