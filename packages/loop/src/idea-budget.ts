// What the Ideas' daily call may spend, and when it may be made. The call shares the Feed's money for the local day: one counter, the feed state's
// `spentTodayUsd`, which both desks add to, and one cap (`SPEND_CAP_USD`), so a person's day of background work never costs more than the cap whichever
// desk spent it. One call to the standard model fills the list for the day; the Ideas tab asking while it is due starts it, and nothing else does.
//
// Pure: no IO, no clock (`now` is an ISO time in UTC, `localDate` is passed in), no log.

import type { IdeaRoundState } from "@sylo/protocol/client/ideas";
import { SPEND_CAP_USD, STEP_MARGIN_USD } from "./feed-budget.ts";

/** The most ideas a list holds live: a day that finds this many on offer asks for no more. */
export const IDEAS_LIVE_MAX = 12;
/** The calls a local day holds, whoever asks for them: the day's one, and a retry of a call that wrote nothing. */
export const IDEA_CALLS_A_DAY_MAX = 2;
/** The minutes since the last call began before a retry of one that wrote none of the person's own ideas (getting-started ones do not count). */
export const IDEA_RETRY_GAP_MINUTES = 10;
/** What the one call may cost at most, so a day does not start a call it could not pay for under the cap. */
export const IDEA_CALL_MARGIN_USD = STEP_MARGIN_USD;

const MINUTE_MS = 60_000;

export type RoundRefusal = "fresh" | "too_soon" | "capped" | "spent";

/** What `ideasDue` reads of the state. */
export type RoundState = Pick<IdeaRoundState, "lastStartedAt" | "day" | "roundsToday" | "newToday">;

export type RoundDue =
  | { readonly run: true; readonly started: Required<RoundState> }
  | { readonly run: false; readonly reason: RoundRefusal; readonly nextAt?: number };

/**
 * Whether the day's call may be made now, on the local date `localDate`, with `live` ideas on offer and `spentUsd` of the day's shared money spent (the feed
 * state's counter, already started over for a new local day). A new local date starts the day's counts over. Over the cap is "spent"; a day that has made
 * its calls is "capped"; a day that has written ideas of the person's own is "fresh", as is a list already full; a retry within its gap of the last call is
 * "too_soon". `nextAt` says when the same ask would be taken, where a gap is all that stops it.
 */
export function ideasDue(
  state: RoundState,
  ask: { readonly now: string; readonly localDate: string; readonly live: number; readonly spentUsd: number },
): RoundDue {
  // The day only moves forward: a device in an earlier zone must not start the counts over, or switching zones would lift the cap.
  const heldDay = state.day;
  const sameDay = heldDay !== undefined && ask.localDate <= heldDay;
  const calls = sameDay ? state.roundsToday : 0;
  const written = sameDay ? state.newToday : 0;
  if (ask.spentUsd + IDEA_CALL_MARGIN_USD > SPEND_CAP_USD) {
    return { run: false, reason: "spent" };
  }
  if (calls >= IDEA_CALLS_A_DAY_MAX) {
    return { run: false, reason: "capped" };
  }
  if (written > 0 || ask.live >= IDEAS_LIVE_MAX) {
    return { run: false, reason: "fresh" };
  }
  const gap = IDEA_RETRY_GAP_MINUTES * MINUTE_MS;
  const last = state.lastStartedAt === undefined ? Number.NaN : Date.parse(state.lastStartedAt);
  if (calls > 0 && !Number.isNaN(last) && Date.parse(ask.now) - last < gap) {
    return { run: false, reason: "too_soon", nextAt: last + gap };
  }
  return { run: true, started: { day: sameDay ? heldDay : ask.localDate, roundsToday: calls + 1, newToday: written, lastStartedAt: ask.now } };
}

/** Whether the shared money for the day leaves room for the one call. */
export function canPlan(spentUsd: number): boolean {
  return spentUsd + IDEA_CALL_MARGIN_USD <= SPEND_CAP_USD;
}
