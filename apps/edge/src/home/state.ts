// A home's online state as its relay observes it (the home spec, rule 19, operation `relay_state`): what the relay saw of its tunnels, folded
// into one of `online`, `starting`, `updating`, `asleep`, `failing`, `offline` and, from 1.10, `leaving`, with the relay's time of the change. The runtime's own word
// moves it only between these, never to `online` without an open, accepted tunnel; `asleep` and `updating` are told only once the tunnel closes
// after the word, so a sleep that never comes leaves the Sylo `online`. Content-free: whether the home can be reached, never why.
import type { RelayState } from "./frames.ts";

/** How long `updating` lasts after its tunnel closed, and `failing` after it began (rule 19). */
export const UPDATING_MS = 10 * 60_000;
export const FAILING_MS = 30 * 60_000;
/** Five tunnels accepted and then closed with no word within ten minutes make `failing` (rule 19). */
export const FAILING_CLOSES = 5;
export const FAILING_WINDOW_MS = 10 * 60_000;

/** What the runtime last said on its open tunnel, in `home_hello` or `home_state_set`. */
export type Said = "starting" | "ready" | "asleep" | "updating" | "leaving";

/** What a word said on an open tunnel makes the state, but `asleep` and `updating`, which wait for its close. */
const SAID_OPEN: Readonly<Record<"starting" | "ready" | "leaving", RelayState>> = Object.freeze({ starting: "starting", ready: "online", leaving: "leaving" });

/** What the relay keeps of a home's state: content-free, as the relay's storage is. */
export interface StateRecord {
  readonly state: RelayState;
  readonly since: number;
  /** Whether a tunnel is open and accepted. */
  readonly open: boolean;
  /** On an open tunnel, the word that sets the state once it closes: `asleep` or `updating`, and none once the runtime said it's back. */
  readonly pending?: "asleep" | "updating";
  /** The times of the tunnels closed with no word, within the window that makes `failing`. */
  readonly closes: readonly number[];
}

/** With nothing ever seen, the home is `offline` since 0. */
export const NEVER_SEEN: StateRecord = Object.freeze({ state: "offline", since: 0, open: false, closes: Object.freeze([]) });

/** One thing the relay saw: a tunnel accepted with its hello's state, a `home_state_set`, a close, or 75 seconds of nothing. */
export type StateEvent =
  | { readonly tunnel: "open"; readonly state: "starting" | "ready"; readonly at: number }
  | { readonly say: Said; readonly at: number }
  | { readonly close: true; readonly at: number }
  | { readonly quiet: true; readonly at: number };

/** The record after `event`, as of its time: first what time alone changed before it. */
export function observe(record: StateRecord, event: StateEvent): StateRecord {
  const now = settle(record, event.at);
  if ("tunnel" in event) {
    return moved(now, event.state === "ready" ? "online" : "starting", event.at, { open: true, closes: now.closes });
  }
  if ("say" in event) {
    if (!now.open) {
      return now;
    }
    if (event.say === "asleep" || event.say === "updating") {
      return { ...now, pending: event.say };
    }
    // From 1.10 a runtime moving the Sylo back holds still and says so on its open tunnel (rule 65).
    return moved(now, SAID_OPEN[event.say], event.at, { open: true, closes: now.closes });
  }
  // A close, or a tunnel gone quiet, which the relay then closes: either ends the tunnel.
  if (!now.open) {
    return now;
  }
  if (now.pending !== undefined) {
    return moved(now, now.pending, event.at, { open: false, closes: now.closes });
  }
  const closes = [...now.closes.filter((at) => at > event.at - FAILING_WINDOW_MS), event.at];
  return moved(now, closes.length >= FAILING_CLOSES ? "failing" : "offline", event.at, { open: false, closes });
}

/** The record as of `now`: `updating` past its 10 minutes and `failing` past its 30 are `offline` since the moment they passed. */
export function settle(record: StateRecord, now: number): StateRecord {
  const ends = endsAt(record);
  return ends !== undefined && now >= ends ? { ...record, state: "offline", since: ends } : record;
}

/** When time alone next changes the state, if it will. */
export function endsAt(record: StateRecord): number | undefined {
  if (record.open) {
    return undefined;
  }
  if (record.state === "updating") {
    return record.since + UPDATING_MS;
  }
  return record.state === "failing" ? record.since + FAILING_MS : undefined;
}

/** The state after `events` in order, as of `now` (operation `relay_state`). */
export function stateAfter(events: readonly StateEvent[], now: number): { readonly state: RelayState; readonly since: number } {
  const record = settle(
    events.reduce((kept, event) => observe(kept, event), NEVER_SEEN),
    now,
  );
  return { state: record.state, since: record.since };
}

// A move to `state` at `at`, which keeps its `since` when the state stays; any word said before it is spent.
function moved(record: StateRecord, state: RelayState, at: number, rest: Pick<StateRecord, "open" | "closes">): StateRecord {
  return { state, since: record.state === state ? record.since : at, ...rest };
}
