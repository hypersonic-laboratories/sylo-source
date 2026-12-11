// What a call costs, as it goes, in dollars of real cost; the person's Sparks are those dollars at the account's fixed rate, booked by the
// edge's metered layer. A call is the one paid thing that runs for minutes on its own, so it is booked while it runs, not only at its end:
// the ring and the answering-machine check at the answer, with the first minute of the line (the vendor rounds a call's engine time up to a
// minute); then every `TICK_MS` the line time since; then at the hang-up the rest, from the vendor's own duration. The model's turns are
// booked by the model layer, as every turn is.
//
// Before a call starts, the person must have Sparks for `START_MINUTES` full minutes (line and model). While it runs, a booking that leaves
// less than a full minute, or that hits a limit, makes your Sylo wrap the call up politely, and the line hangs up `SPARKS_HANGUP_MS` later if
// it is still up. Whatever the Sparks, no call runs past its cap: at most 15 minutes, with a prompted wrap-up and a goodbye before the end.

/** What a call's parts cost, in USD. Each can be overridden by the edge's environment. */
export interface CallRates {
  /** A minute of an answered call: the voice engine, call control, the termination and the media stream. */
  readonly lineUsdPerMin: number;
  /** A minute of ringing. */
  readonly ringUsdPerMin: number;
  /** One line-type and caller-name lookup. */
  readonly lookupUsd: number;
  /** The answering-machine check, once a call. */
  readonly amdUsd: number;
  /** A full minute, line and model together: the start reserve and the wrap-up threshold are counted in these. */
  readonly fullUsdPerMin: number;
}

export const DEFAULT_RATES: CallRates = Object.freeze({
  lineUsdPerMin: 0.0625,
  ringUsdPerMin: 0.002,
  lookupUsd: 0.0055,
  amdUsd: 0.0065,
  fullUsdPerMin: 0.075,
});

/** The environment variable each rate is read from. */
export const RATE_VARIABLES: Readonly<Record<keyof CallRates, string>> = Object.freeze({
  lineUsdPerMin: "CALL_LINE_USD_PER_MIN",
  ringUsdPerMin: "CALL_RING_USD_PER_MIN",
  lookupUsd: "CALL_LOOKUP_USD",
  amdUsd: "CALL_AMD_USD",
  fullUsdPerMin: "CALL_FULL_USD_PER_MIN",
});

/** No rate is believed above this many dollars: a typo (`625` for `0.0625`) falls back to the default instead of draining a week in a call. */
const RATE_CEILING_USD = 10;

/** The rates from the edge's environment: each a number above 0 and at most 10, its default otherwise. */
export function readCallRates(env: Readonly<Record<string, string | undefined>>): CallRates {
  const read = (key: keyof CallRates): number => {
    const text = env[RATE_VARIABLES[key]];
    const value = text === undefined || text.trim() === "" ? Number.NaN : Number(text);
    return Number.isFinite(value) && value > 0 && value <= RATE_CEILING_USD ? value : DEFAULT_RATES[key];
  };
  const keys = Object.keys(DEFAULT_RATES) as (keyof CallRates)[];
  return Object.fromEntries(keys.map((key) => [key, read(key)])) as unknown as CallRates;
}

/** Full minutes of Sparks a call needs before it starts. */
export const START_MINUTES = 3;
/** How often a live call's line time is booked. */
export const TICK_MS = 30_000;
/** The vendor's least billed engine time for an answered call. */
export const FIRST_MINUTE_MS = 60_000;
/** After a Sparks wrap-up, how long the call may run before the line is hung up. */
export const SPARKS_HANGUP_MS = 45_000;

/** The Sparks a call needs before it starts, in USD. */
export function startReserveUsd(rates: CallRates): number {
  return START_MINUTES * rates.fullUsdPerMin;
}

/** Whether the person's Sparks left (in USD) cover the start reserve. Checked at the proposal and again at the approval or placement. */
export function hasStartReserve(leftUsd: number, rates: CallRates): boolean {
  return Number.isFinite(leftUsd) && leftUsd >= startReserveUsd(rates);
}

/** Whether a booking leaves the call to be wrapped up now: a limit hit (the week's Sparks, the day's ceiling) or less than a full minute left. */
export function shouldWrapUp(input: { readonly limited: boolean; readonly leftUsd: number }, rates: CallRates): boolean {
  return input.limited || !(input.leftUsd >= rates.fullUsdPerMin);
}

export interface MeterState {
  /** When the call was dialled, ms since the epoch. */
  readonly dialedAt: number;
  /** When it was answered, if it was. */
  readonly answeredAt?: number;
  /** Line time booked so far, ms from the answer. */
  readonly bookedMs: number;
  /** Whether the hang-up's booking is done: nothing more is booked. */
  readonly closed: boolean;
}

export interface Booking {
  readonly state: MeterState;
  /** What to book now, USD; 0 for nothing. */
  readonly usd: number;
}

const minutes = (ms: number): number => Math.max(0, ms) / 60_000;

/** A call's meter when it is dialled. */
export function startMeter(dialedAt: number): MeterState {
  return { dialedAt, bookedMs: 0, closed: false };
}

/** The answer: the ringing, the answering-machine check and the first minute of the line. A second answer books nothing. */
export function meterAnswer(state: MeterState, at: number, rates: CallRates): Booking {
  if (state.answeredAt !== undefined || state.closed) {
    return { state, usd: 0 };
  }
  const usd = minutes(at - state.dialedAt) * rates.ringUsdPerMin + rates.amdUsd + minutes(FIRST_MINUTE_MS) * rates.lineUsdPerMin;
  return { state: { ...state, answeredAt: at, bookedMs: FIRST_MINUTE_MS }, usd };
}

/** A tick while the call is live: the line time since the last booking, if the call has run past what was booked. */
export function meterTick(state: MeterState, now: number, rates: CallRates): Booking {
  if (state.answeredAt === undefined || state.closed) {
    return { state, usd: 0 };
  }
  const elapsed = now - state.answeredAt;
  if (elapsed <= state.bookedMs) {
    return { state, usd: 0 };
  }
  return { state: { ...state, bookedMs: elapsed }, usd: minutes(elapsed - state.bookedMs) * rates.lineUsdPerMin };
}

/**
 * The hang-up: for a call never answered, the ringing; for an answered one, the line time past what was booked, from the vendor's duration in
 * seconds when it gave one (its bill), else from the clock. Never less than the first minute, never a refund: line time already booked by a
 * tick that ran ahead of the vendor's count stays booked.
 */
export function meterHangup(state: MeterState, input: { readonly at: number; readonly durationSeconds?: number }, rates: CallRates): Booking {
  if (state.closed) {
    return { state, usd: 0 };
  }
  if (state.answeredAt === undefined) {
    return { state: { ...state, closed: true }, usd: minutes(input.at - state.dialedAt) * rates.ringUsdPerMin };
  }
  const duration = input.durationSeconds;
  const lineMs = duration !== undefined && Number.isFinite(duration) && duration >= 0 ? duration * 1000 : input.at - state.answeredAt;
  const billed = Math.max(FIRST_MINUTE_MS, lineMs);
  const usd = billed > state.bookedMs ? minutes(billed - state.bookedMs) * rates.lineUsdPerMin : 0;
  return { state: { ...state, bookedMs: Math.max(billed, state.bookedMs), closed: true }, usd };
}

/** The longest any call runs, in minutes, whatever was approved. */
export const CALL_CAP_MINUTES = 15;
/** The line's own time limit, in seconds: the cap with 45 seconds of slack, as a backstop if our hang-up never lands. */
export const LINE_TIME_LIMIT_SECONDS = CALL_CAP_MINUTES * 60 + 45;
/** How long the line rings before giving up, in seconds. */
export const RING_TIMEOUT_SECONDS = 30;

export type CapStep = "wrap-up" | "goodbye" | "hangup";

/** When each step of a call's end comes, in ms from the answer. */
export interface CapPlan {
  readonly wrapUpAt: number;
  readonly goodbyeAt: number;
  readonly hangupAt: number;
}

/**
 * The end of a call allowed `approvedMinutes` (cut to 1 to 15): a prompted wrap-up 90 seconds before the end, a goodbye 30 seconds before
 * it, the hang-up at it. A short call keeps its steps inside it: the wrap-up at most half the call before the end, the goodbye a quarter.
 */
export function capPlan(approvedMinutes: number): CapPlan {
  const whole = Number.isFinite(approvedMinutes) ? Math.round(approvedMinutes) : CALL_CAP_MINUTES;
  const capMs = Math.min(CALL_CAP_MINUTES, Math.max(1, whole)) * 60_000;
  return { wrapUpAt: capMs - Math.min(90_000, capMs / 2), goodbyeAt: capMs - Math.min(30_000, capMs / 4), hangupAt: capMs };
}

const STEPS: readonly CapStep[] = ["wrap-up", "goodbye", "hangup"];

/** The latest step due at `elapsedMs` that comes after `done` (the last step taken), or undefined when none is due yet. */
export function dueCapStep(plan: CapPlan, elapsedMs: number, done: CapStep | undefined): CapStep | undefined {
  const at: Readonly<Record<CapStep, number>> = { "wrap-up": plan.wrapUpAt, goodbye: plan.goodbyeAt, hangup: plan.hangupAt };
  const after = done === undefined ? 0 : STEPS.indexOf(done) + 1;
  let due: CapStep | undefined;
  for (const step of STEPS.slice(after)) {
    if (elapsedMs >= at[step]) {
      due = step;
    }
  }
  return due;
}

/** When the next step after `done` comes, in ms from the answer; undefined once the hang-up is done. */
export function nextCapAt(plan: CapPlan, done: CapStep | undefined): number | undefined {
  switch (done) {
    case undefined:
      return plan.wrapUpAt;
    case "wrap-up":
      return plan.goodbyeAt;
    case "goodbye":
      return plan.hangupAt;
    case "hangup":
      return undefined;
  }
}
