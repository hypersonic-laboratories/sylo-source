// What stands between a paid call and the account's day: every model call and every search asks a guard whether the day has room before it
// leaves, and tells it what the call cost once it ends. The guard is the account-wide ledger (`../account-spend.ts`); this layer only knows the
// two-method contract, so it stays free of storage and plans.

import { LOST_INPUT_USD_PER_MILLION, LOST_OUTPUT_USD_PER_MILLION, unpricedUsd } from "@sylo/loop/unpriced";
import type { SparksCategory } from "@sylo/protocol/client/frames";

/** The account's day of paid work, as the model and search layers see it. */
export interface SpendGuard {
  /** False once the day's spend or call count is used up: the call is refused before anything is sent. */
  allows(): boolean;
  /** Whether another call on the person's own model fits: it costs no Sparks, so only the day's count of calls matters. Absent where the guard has no such count. */
  allowsOwn?(): boolean;
  /**
   * Begins one paid model call: undefined when it does not fit counting the calls begun and not yet booked (each held at `IN_FLIGHT_CALL_USD`), so calls begun together
   * cannot all pass the last room; else the call's end, to run once it is booked. Absent where the guard holds no such count, and the call is held to `allows` alone.
   */
  begin?(): (() => void) | undefined;
  /** Which limit `begin` (or `allows`) refuses a call for now, the calls in flight counted: the week's Sparks or the day's ceiling; undefined when one fits. */
  stops?(): "week" | "day" | undefined;
  /** Books `usd` (as the provider reported it, or estimated) and `calls` calls against the day; both optional-safe, a bad number counts as nothing. */
  record(usd: number, calls?: number): void;
  /** What the guard books under, where the account's ledger handed it out for one kind of work: at home, what a gateway call names (the home spec, rule 25). */
  readonly category?: SparksCategory;
}

/**
 * The kinds of work the person's own guard (`AccountSpend.as`) books under: every category but the two a task's work is made of. A task's cost is booked under `tasks` and `browser` through its
 * own `RunGuard` (`AccountSpend.booker`), so a desk that is not a task's cannot book into the row a task's cost is read against: the type refuses it.
 */
export type PersonCategory = Exclude<SparksCategory, "tasks" | "browser">;

declare const person: unique symbol;
declare const run: unique symbol;

/**
 * The person's own guard: what the ledger's `as` hands out, for work that is the person's whoever started it (a turn, the feed, Mepedia, the phone line), with no run
 * whose work it is. It is not a run's: a layer a task reaches takes a `RunGuard`, so handing it this one is a type error. A layer that is the person's alone takes this
 * type, and so is named by it (`docs/architecture/sparks-usage.md`, "Not yet the app's").
 */
export interface PersonGuard extends SpendGuard {
  readonly [person]: true;
}

/**
 * A run's guard: what a `Booker` hands out, made from the run's own source (`run-work.ts`), so it names the Hub app that started the run, when one did. Every paid
 * layer a task reaches takes this type, never a `SpendGuard` that the person's own would also fit.
 */
export interface RunGuard extends SpendGuard {
  readonly [run]: true;
  /** The task this guard books for, when it is one task's (`AccountSpend.booker(app, runId)`): the owner of every booking it makes, resolved where the booking is kept. */
  readonly runId?: string;
}

declare const safety: unique symbol;

/**
 * The guard of the check of an item another person sent (`AccountSpend.safetyGuard`): it asks the account's day and the check's own cap, books to the day and the
 * team's `safety` row, and never to the person's week of Sparks, so it is neither a person's guard nor a run's. The judge that reads such an item takes only this type
 * (`safety-judge.ts`), so the check cannot be booked as the person's own work by mistake.
 */
export interface SafetyGuard extends SpendGuard {
  readonly [safety]: true;
}

/**
 * What a paid model call that has begun and is not booked yet is held at against the week and the day, a heavy step's cost (about $0.04 at the dear rates below with 60k
 * tokens in and 4k out), not the 128k-in, 16k-out worst case: a typical step costs a tenth of this, so a person with room is never refused for it.
 */
export const IN_FLIGHT_CALL_USD = 0.02;

/** What a call whose provider reported tokens but no cost is booked at: the dear rates, which a run's own spend cap counts it at too (`@sylo/loop/unpriced`). */
export { unpricedUsd };

/** Roughly four characters a token, the usual rule of thumb. */
const CHARS_PER_TOKEN = 4;

/**
 * What an attempt that carried `chars` characters of request, and streamed `outputChars` back, is booked at when it was cut off (given up on, or
 * stopped by the person) before its usage arrived, which comes in the stream's last chunk: the provider bills what it took and what it wrote.
 */
export function lostAttemptUsd(chars: number, outputChars = 0): number {
  const usd = (Math.max(0, chars) * LOST_INPUT_USD_PER_MILLION + Math.max(0, outputChars) * LOST_OUTPUT_USD_PER_MILLION) / CHARS_PER_TOKEN / 1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}
