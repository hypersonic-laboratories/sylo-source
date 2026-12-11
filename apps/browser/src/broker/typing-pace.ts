// How long a person's typing takes: the pause before each key and how long each key is held. The box's keys otherwise land a millisecond or
// two apart, which no hand does, and a page that watches the keys' timing can tell. The pauses are log-normal, as the times between a
// person's keystrokes are: mostly near the middle, now and then a long one, never constant.

/** The pause before a key, in ms: its least and its most, and the middle a person types at (about 75 ms mean). */
export const KEY_GAP_MIN_MS = 40;
export const KEY_GAP_MAX_MS = 140;
const KEY_GAP_MEDIAN_MS = 70;
/** How long a key is held, from its key down to its key up, in ms. */
export const KEY_HOLD_MIN_MS = 30;
export const KEY_HOLD_MAX_MS = 110;
const KEY_HOLD_MEDIAN_MS = 58;
const SPREAD = 0.35;
/** About what one pause takes on average, which is how a text's pauses are fitted to the time a call has. */
const MEAN_PAUSE_MS = 68;
/** The most time all the pauses of one `type` take together, whatever the text, and how much of the call's budget they leave alone. */
export const TYPE_PAUSE_MAX_MS = 7000;
const TYPE_ROOM_MS = 3000;

/** The pauses a typed text takes and how they are waited, so a test can set them. */
export interface Pace {
  /** The pause before the next key, in ms. */
  gap(): number;
  /** How long the next key is held, in ms. */
  hold(): number;
  /** Waits `ms`, or less when `signal` aborts. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

/** A standard normal number from `random`, by the Box-Muller transform. */
function normal(random: () => number): number {
  const u = Math.max(random(), Number.EPSILON);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/** A log-normal time around `median`, within `[least, most]`: a sample outside is drawn again, so the ends are not heaped up. */
function sample(random: () => number, median: number, least: number, most: number): number {
  for (let tries = 0; tries < 12; tries++) {
    const ms = median * Math.exp(SPREAD * normal(random));
    if (ms >= least && ms <= most) {
      return ms;
    }
  }
  return median;
}

export const keyGap = (random: () => number = Math.random): number => sample(random, KEY_GAP_MEDIAN_MS, KEY_GAP_MIN_MS, KEY_GAP_MAX_MS);
export const keyHold = (random: () => number = Math.random): number => sample(random, KEY_HOLD_MEDIAN_MS, KEY_HOLD_MIN_MS, KEY_HOLD_MAX_MS);

/** Waits `ms`, ending early (and quietly) when `signal` aborts, so a cancel doesn't sit out a pause. */
export function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** A person's: log-normal pauses, waited on real timers. */
export const humanPace: Pace = { gap: () => keyGap(), hold: () => keyHold(), wait: waitFor };

/**
 * The pauses of one `type` call. Each is waited as the pace gives it, but fitted to the call: all of them together stay under
 * `TYPE_PAUSE_MAX_MS` and leave the call's budget `TYPE_ROOM_MS` to spare, shortened evenly (never to nothing at once) when the text is long or
 * the budget short, and a cancel ends a pause where it is. `pauses` is how many it expects to wait.
 */
export class Pacing {
  readonly #pace: Pace;
  readonly #signal: AbortSignal;
  readonly #deadline: number;
  /** What all the pauses may add up to, from the budget at the start; the deadline is looked at again at each, as the time goes by. */
  readonly #total: number;
  #left: number;
  #spent = 0;

  constructor(pace: Pace, signal: AbortSignal, deadline: number, pauses: number) {
    this.#pace = pace;
    this.#signal = signal;
    this.#deadline = deadline;
    this.#total = Math.min(TYPE_PAUSE_MAX_MS, deadline - Date.now() - TYPE_ROOM_MS);
    this.#left = pauses;
  }

  /** The pause before a key. */
  gap(): Promise<void> {
    return this.#take(this.#pace.gap());
  }

  /** The time a key is held. */
  hold(): Promise<void> {
    return this.#take(this.#pace.hold());
  }

  async #take(ms: number): Promise<void> {
    const room = Math.max(0, Math.min(this.#total - this.#spent, this.#deadline - Date.now() - TYPE_ROOM_MS));
    const fit = Math.min(1, room / (Math.max(1, this.#left) * MEAN_PAUSE_MS));
    const wait = Math.min(ms * fit, room);
    this.#left -= 1;
    this.#spent += wait;
    await this.#pace.wait(wait, this.#signal);
  }
}
